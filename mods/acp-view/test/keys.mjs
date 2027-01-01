/** Presses a key as Herdr does with the textarea focused: the last binding whose context the box has, then the box's action. -> false: the key is the textarea's. */
export function press(box, bound, keystroke, cx) {
  const contexts = box.fake.calls.filter(([k]) => k === "key_context").map(([, c]) => c);
  const hit = bound.findLast((b) => b.keystroke === keystroke && contexts.some((c) => b.context === c || b.context === c + " > Input"));
  if (!hit) return false;
  box.fake.calls.find(([k, name]) => k === "on_action" && name === hit.action)[2]({}, cx);
  return true;
}
