import { useRef, useState } from "react";
import { availableLanguages, language, t } from "../i18n";
import { chosenLanguage, languageChoices, switchLanguage } from "../i18n/choices";
import { ContextMenu } from "./ContextMenu";
import { ChevronDownIcon, GlobeIcon } from "./Icons";
import { Button } from "./ui/Button";

/**
 * The language in use, on the start screen, and a menu to choose another: so someone who
 * can't read the language it's in finds the choice without looking through Settings.
 */
export function LanguageButton() {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<DOMRect | null>(null);
  const chosen = chosenLanguage();
  const name = availableLanguages().find((each) => each.code === language())?.name ?? language();
  return (
    <>
      <Button
        ref={button}
        kind="outline"
        size="small"
        className="language-button"
        title={t("language.chooseALanguage")}
        aria-haspopup="menu"
        aria-expanded={open !== null}
        onClick={() => setOpen(button.current?.getBoundingClientRect() ?? null)}
      >
        <GlobeIcon size={14} />
        {name}
        <ChevronDownIcon size={12} />
      </Button>
      {open && (
        <ContextMenu
          x={open.left}
          y={open.bottom + 4}
          above={open.top - 4}
          items={languageChoices().map((choice, index) => ({
            label: choice.label,
            aside: choice.detail || undefined,
            checked: choice.value === chosen,
            separated: index === 1,
            onSelect: () => switchLanguage(choice.value),
          }))}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}
