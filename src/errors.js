export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const fail = (status, code, message) => { throw new ApiError(status, code, message); };
export function check(condition, message) {
  if (!condition) fail(400, 'VALIDATION_ERROR', message);
}
export function point(p, name) {
  check(p && Number.isFinite(p.lat) && Number.isFinite(p.lng) &&
    Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180, `${name} must be {lat, lng}`);
  return { lat: p.lat, lng: p.lng };
}
