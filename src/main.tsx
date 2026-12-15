// The language comes first, before any of the interface's modules load, so every phrase is
// in it, even the ones worked out as a module loads (see i18n/index.ts).
import { startLanguage } from "./i18n";

void startLanguage().then(() => import("./start"));
