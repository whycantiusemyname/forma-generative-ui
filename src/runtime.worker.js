import { evaluateTree, resolveTurnSubmission } from "./runtime-core.js";

self.onmessage = ({ data }) => {
  if (data.kind === "issueTurn")
    self.postMessage({ kind: "turn", ...resolveTurnSubmission(data) });
  else self.postMessage(evaluateTree(data));
};
