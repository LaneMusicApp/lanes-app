import en from "./locales/en.json";
import ru from "./locales/ru.json";
import uk from "./locales/uk.json";
import es from "./locales/es.json";
import de from "./locales/de.json";
import it from "./locales/it.json";
import fr from "./locales/fr.json";
import pl from "./locales/pl.json";
import tr from "./locales/tr.json";
import pt from "./locales/pt.json";
import cs from "./locales/cs.json";
import nl from "./locales/nl.json";
import et from "./locales/et.json";
import sr from "./locales/sr.json";
import hr from "./locales/hr.json";
import ro from "./locales/ro.json";
import bg from "./locales/bg.json";
import flip from "./locales/ru-x-flip.json";
import type { Locale } from "./locale";

export const translations: Record<Locale, Record<string, unknown>> = {
  en,
  ru,
  uk,
  es,
  de,
  it,
  fr,
  pl,
  tr,
  pt,
  cs,
  nl,
  et,
  sr,
  hr,
  ro,
  bg,
  "ru-x-flip": flip,
};
