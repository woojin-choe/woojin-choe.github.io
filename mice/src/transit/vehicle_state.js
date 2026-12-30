/**
 * Deterministic vehicle position interpolation along road-shape cumulative distance (Section 6-7).
 *
 * Pure function of (tSec, transitIndex, capacityTracker?):
 * guarantees identical vehicle state regardless of playback speed, pause, rewind, or seek!
 */

function sampleShapeAtDist(shape, distM) {
  const pts = shape.ordered_points;
  const cums = shape.cum_distances_m;
  if (!pts || pts.length === 0) return { x: 0, z: 0, headingRad: 0 };
  if (pts.length === 1 || distM <= 0) {
    const dx = pts.length > 1 ? pts[1][0] - pts[0][0] : 1;
    const dz = pts.length > 1 ? pts[1][1] - pts[0][1] : 0;
    return { x: pts[0][0], z: pts[0][1], headingRad: Math.atan2(dx, dz) };
  }
  const maxD = cums[cums.length - 1];
  if (distM >= maxD) {
    const n = pts.length;
    const dx = pts[n - 1][0] - pts[n - 2][0];
    const dz = pts[n - 1][1] - pts[n - 2][1];
    return { x: pts[n - 1][0], z: pts[n - 1][1], headingRad: Math.atan2(dx, dz) };
  }

  // Binary search segment
  let lo = 0;
  let hi = cums.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cums[mid] <= distM) lo = mid;
    else hi = mid;
  }
  const segLen = cums[hi] - cums[lo] || 1;
  const u = Math.max(0, Math.min(1, (distM - cums[lo]) / segLen));
  const x = pts[lo][0] + (pts[hi][0] - pts[lo][0]) * u;
  const z = pts[lo][1] + (pts[hi][1] - pts[lo][1]) * u;
  const headingRad = Math.atan2(pts[hi][0] - pts[lo][0], pts[hi][1] - pts[lo][1]);
  return { x, z, headingRad };
}

export function getActiveVehiclesAt(tSec, transitIndex, capacityTracker = null, options = {}) {
  const basisFilter = options.basisFilter || null; // optional Set of allowed bases
  const active = [];

  for (const trip of transitIndex.activeTrips) {
    if (basisFilter && !basisFilter.has(trip.departure_basis)) continue;
    const sts = transitIndex.stopTimesByTrip.get(trip.trip_id);
    if (!sts || sts.length < 2) continue;
    const first = sts[0];
    const last = sts[sts.length - 1];
    if (tSec < first.arrival_sec || tSec > last.arrival_sec) continue;

    const shape = transitIndex.shapesById.get(trip.shape_id);
    if (!shape) continue;

    // Locate current stop dwell or inter-stop running segment via binary search
    let segIdx = 0;
    let lo = 0;
    let hi = sts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sts[mid].arrival_sec <= tSec) {
        segIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    const curStop = sts[segIdx];
    const nextStop = sts[Math.min(sts.length - 1, segIdx + 1)];
    let distM = curStop.shape_dist_m;
    let status = 'at_stop';

    if (tSec > curStop.departure_sec && segIdx < sts.length - 1) {
      const dur = Math.max(1, nextStop.arrival_sec - curStop.departure_sec);
      const f = Math.max(0, Math.min(1, (tSec - curStop.departure_sec) / dur));
      distM = curStop.shape_dist_m + (nextStop.shape_dist_m - curStop.shape_dist_m) * f;
      status = 'running';
    }

    const pos = sampleShapeAtDist(shape, distM);
    const stopObj = transitIndex.stopsById.get(curStop.stop_id);
    const nextStopObj = transitIndex.stopsById.get(nextStop.stop_id);
    const pat = transitIndex.patternsById.get(trip.pattern_id);

    let miceOnboard = 0;
    let bgLoad = 0;
    if (capacityTracker) {
      const rec = capacityTracker.state.get(trip.trip_id);
      if (rec) {
        bgLoad = rec.bgLoad;
        const sIdx = Math.min(segIdx, rec.miceSegments.length - 1);
        miceOnboard = rec.miceSegments[sIdx] || 0;
      }
    }

    active.push({
      trip_id: trip.trip_id,
      route_no: trip.route_no,
      route_name: pat?.route_name || trip.route_no,
      direction_id: trip.direction_id,
      mode: trip.mode,
      time_basis: trip.departure_basis,
      geometry_basis: shape.geometry_basis,
      status,
      x: Math.round(pos.x * 100) / 100,
      z: Math.round(pos.z * 100) / 100,
      headingRad: pos.headingRad,
      current_stop_name: stopObj?.name || curStop.stop_id,
      next_stop_name: nextStopObj?.name || nextStop.stop_id,
      next_arrival_sec: nextStop.arrival_sec,
      capacity: trip.capacity,
      bg_load: bgLoad,
      mice_onboard: miceOnboard,
      vehicle_id: trip.vehicle_id || null,
    });
  }

  return active;
}
