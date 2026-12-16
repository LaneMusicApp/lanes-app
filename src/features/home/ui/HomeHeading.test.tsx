import { describe, expect, it } from "vitest";
import { splitHomeTitle } from "./HomeHeading";
describe("themeable home headings", () => {
  it("preserves the localized text while emphasizing the trailing phrase", () => {
    expect(splitHomeTitle("Самые прослушиваемые за всё время")).toEqual(["Самые", " прослушиваемые за всё время"]);
    expect(splitHomeTitle("Најслушанији извођачи")).toEqual(["Најслушанији"," извођачи"]);
  });
  it("keeps a one-word heading in one styled span", () => {
    expect(splitHomeTitle("Weiterhören")).toEqual(["","Weiterhören"]);
  });
});
