export function createVerificationInteractions(PiSessionInteractions, label, failures) {
  const snapshots = [];
  const interactions = new PiSessionInteractions({
    sessionId: label,
    interactive: true,
    tools: [
      { name: "host_echo", description: "Host write", parameters: {}, risk: "write" },
      { name: "host_wait", description: "Host wait", parameters: {}, risk: "read" },
    ],
    getMode: () => "manual",
    send(snapshot) {
      snapshots.push(structuredClone(snapshot));
      setImmediate(() => {
        for (const approval of snapshot.approvals) {
          interactions.permissions.decide(
            approval.requestId,
            JSON.parse(approval.input).deny ? "deny" : "allow"
          );
        }
        for (const question of snapshot.questions) {
          const error = interactions.questions.answer(question.requestId, [
            { questionId: "host-choice", selectedValues: ["yes"], otherText: "" },
          ]);
          if (error) failures.push(error);
        }
      });
    },
  });
  return { interactions, snapshots };
}
