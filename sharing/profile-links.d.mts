export type ProfileBioPart =
  | { type: "text"; text: string }
  | { type: "link"; id: string; url: string };
export function splitProfileBio(bio: string): ProfileBioPart[];
export function profileLinkIds(parts: ProfileBioPart[]): string[];
