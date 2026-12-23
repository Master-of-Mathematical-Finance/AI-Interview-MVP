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

/** The requests a student needs most, always on screen during the live interview. */
export const SPOKEN_REQUESTS = "“give me a hint”, “explain it”, “next question” or “go back”";

/** What the student can say in the live interview, and what it does. */
const WAYS = [
  { say: "Give me a hint", does: "A nudge appears on screen" },
  { say: "Explain it", does: "It talks you through the answer and writes the key points" },
  { say: "Can you repeat that?", does: "Reads the question again, as Try again does" },
  { say: "Next question", does: "Moves on" },
  { say: "Go back", does: "Returns to the question before. You can also pick one in the list" },
  { say: "I'm done", does: "Ends the interview, as End interview does" },
];

export function VoiceGuide({ headingId }: { headingId: string }) {
  return (
    <div className="guide">
      <h2 id={headingId}>Talk to the interviewer</h2>
      <p>There is little to click. Say what you want in your own words.</p>
      <table>
        <thead>
          <tr>
            <th scope="col">Say</th>
            <th scope="col">What happens</th>
          </tr>
        </thead>
        <tbody>
          {WAYS.map(({ say, does }) => (
            <tr key={say}>
              <th scope="row">“{say}”</th>
              <td>{does}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
