import type { ChoiceOption } from '../ai/choices';
import { internalRoute } from '../ai/chat';

/**
 * Tappable choices under an AI reply. Tapping a plain choice sends its text
 * as the learner's next message; a choice with an in-app address opens that
 * screen. Once the learner has answered (tapped one, or typed their own
 * message), the row disables — pass `disabled` for that.
 */
export default function Choices({
  choices,
  disabled = false,
  onPick,
  onOpen
}: {
  choices: ChoiceOption[];
  disabled?: boolean;
  onPick: (text: string) => void;
  onOpen?: (href: string) => void;
}) {
  if (!choices.length) return null;
  return (
    <div className="choice-row" role="group" aria-label="Suggested next steps">
      {choices.map((choice, i) => {
        const route = choice.href ? internalRoute(choice.href) : null;
        if (route) {
          return (
            <a
              key={`${choice.label}-${i}`}
              className="btn btn-outline choice-btn"
              href={route}
              aria-disabled={disabled || undefined}
              onClick={(e) => {
                if (disabled) {
                  e.preventDefault();
                  return;
                }
                if (onOpen) {
                  e.preventDefault();
                  onOpen(route);
                }
              }}
            >
              {choice.label}
            </a>
          );
        }
        return (
          <button
            key={`${choice.label}-${i}`}
            type="button"
            className="btn btn-outline choice-btn"
            disabled={disabled}
            onClick={() => onPick(choice.send ?? choice.label)}
          >
            {choice.label}
          </button>
        );
      })}
    </div>
  );
}
