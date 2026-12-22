import { Icon } from "@/components/ui/icons";

const SEEN = "superday.interview-guide-seen";
// A browser may refuse storage: the interview goes on, and the guide shows again next time.
export const guideSeen = () => {
  try {
    return localStorage.getItem(SEEN) !== null;
  } catch {
    return false;
  }
};
export const markGuideSeen = () => {
  try {
    localStorage.setItem(SEEN, "1");
  } catch {}
};

/** What the student can say in the live interview, and the control that does the same. */
const WAYS: { say: string; click: React.ReactNode }[] = [
  {
    say: "Next question",
    click: (
      <>
        <Icon name="skip" /> Skip
      </>
    ),
  },
  { say: "Go back", click: "The question in the list" },
  {
    say: "Give me a hint",
    click: (
      <>
        <Icon name="bulb" /> Show hint
      </>
    ),
  },
  {
    say: "Can you repeat that?",
    click: (
      <>
        <Icon name="volume" /> Ask again
      </>
    ),
  },
  {
    say: "Explain it",
    click: (
      <>
        <Icon name="book" /> Explain it
      </>
    ),
  },
  {
    say: "I'm done",
    click: (
      <>
        <Icon name="logout" /> End interview
      </>
    ),
  },
];

export function VoiceGuide({ headingId }: { headingId: string }) {
  return (
    <div className="guide">
      <h2 id={headingId}>Talk to the interviewer</h2>
      <p>Say what you want in your own words, or use the button that does the same.</p>
      <table>
        <thead>
          <tr>
            <th scope="col">Say</th>
            <th scope="col">Or click</th>
          </tr>
        </thead>
        <tbody>
          {WAYS.map(({ say, click }) => (
            <tr key={say}>
              <th scope="row">“{say}”</th>
              <td>
                <span className="guide__click">{click}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
