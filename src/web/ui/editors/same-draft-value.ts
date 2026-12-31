
export function sameDraftValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) return false;
  if (Array.isArray(left)) {
    return Array.isArray(right) && left.length === right.length && left.every((value, index) => sameDraftValue(value, right[index]));
  }
  if (Array.isArray(right)) return false;
  const fields = Object.entries(left).filter(([, value]) => value !== undefined);
  return fields.length === Object.values(right).filter(value => value !== undefined).length
    && fields.every(([key, value]) => Object.hasOwn(right, key) && sameDraftValue(value, Reflect.get(right, key)));
}
