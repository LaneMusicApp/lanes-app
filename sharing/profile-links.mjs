// Only canonical Lane share URLs are parsed. Other text stays verbatim.
export function splitProfileBio(bio) {
  const pattern = /(^|[\s([{"'«])https:\/\/lane-app\.site\/s\/([A-Za-z0-9_-]{22})(?=$|[\s)\]}",.!:;»])/gi;
  const parts = [];
  let end = 0;
  for (const match of bio.matchAll(pattern)) {
    const start = match.index + match[1].length;
    if (start > end) parts.push({ type: "text", text: bio.slice(end, start) });
    end = match.index + match[0].length;
    parts.push({ type: "link", id: match[2], url: bio.slice(start, end) });
  }
  if (end < bio.length) parts.push({ type: "text", text: bio.slice(end) });
  return parts;
}

export function profileLinkIds(parts) {
  // The bio is short; keep repeated URLs from causing repeated lookups.
  return [...new Set(parts.filter(part => part.type === "link").map(part => part.id))].slice(0, 6);
}
