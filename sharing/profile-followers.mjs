// Prefer the actual follow list, when the service grants access to it.
// A failed or malformed list is not an empty list.
export function followerCount(followers, fallback) {
  if (!Array.isArray(followers) || !followers.every(user => typeof user?.id === "string" && user.id)) return fallback;
  return new Set(followers.map(user => user.id)).size;
}
