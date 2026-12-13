import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "./locale";
import { createTranslatorSync } from "./translator";
import { translations } from "./data";

describe("Перевёртышский locale", () => {
  it("is a selectable and complete Russian-based interface locale", () => {
    expect(SUPPORTED_LOCALES).toContain("ru-x-flip");
    expect(Object.keys(translations["ru-x-flip"])).toEqual(expect.arrayContaining(Object.keys(translations.ru)));
    expect(createTranslatorSync("ru-x-flip")("login.auth_subtitle_login")).not.toBe(createTranslatorSync("ru")("login.auth_subtitle_login"));
  });
  it("preserves Russian plural forms and interpolates counts", () => {
    const t = createTranslatorSync("ru-x-flip");
    expect(t("common.songs", { count: 21 })).toBe("21 пęсня");
    expect(t("common.songs", { count: 22 })).toBe("22 пęснn");
    expect(t("common.songs", { count: 12 })).toBe("12 пęсęн");
  });
});
