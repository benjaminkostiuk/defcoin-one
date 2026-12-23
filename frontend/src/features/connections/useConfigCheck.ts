import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { checkConnectionMutation } from "@/client/@tanstack/react-query.gen";
import type { ExchangeResponse } from "@/client/types.gen";
import { fieldErrors } from "@/features/connections/formErrors";
import {
  type ConfigValues,
  configToSend,
  KEY_MESSAGE,
  localProblems,
  looksLikeKey,
} from "@/features/connections/schema";

export type CheckStatus =
  | "none" // this exchange has nothing to check
  | "waiting" // the inputs are not complete or not in the right shape
  | "checking"
  | "passed"
  | "rejected"
  | "unreachable";

type Outcome = {
  key: string;
  status: "passed" | "rejected" | "unreachable";
  message?: string;
};

/**
 * Asks the server whether the exchange accepts the typed settings, every time they change.
 * Nothing is created until the latest settings have passed (C-3). A value shaped like a
 * private key is cleared and never sent.
 */
export function useConfigCheck({
  exchange,
  config,
  clear,
}: {
  exchange: ExchangeResponse | undefined;
  config: ConfigValues;
  clear: (name: string) => void;
}) {
  const test = useMutation(checkConnectionMutation());
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [cleared, setCleared] = useState<string[]>([]);

  const fields = exchange?.config_fields ?? [];
  const gated = exchange?.can_test === true;
  const problems = localProblems(fields, config);
  const complete = fields.every(
    ({ name, type, required }) => type !== "string" || !required || config[name] !== "",
  );
  const ready = gated && complete && Object.keys(problems).length === 0;
  const payload = JSON.stringify({ exchange: exchange?.key, config: configToSend(fields, config) });

  const latest = useRef({ exchange, fields, payload, clear });
  latest.current = { exchange, fields, payload, clear };

  // Keys are cleared at once, before anything can send them.
  useEffect(() => {
    const now = latest.current;
    const keys = now.fields.filter(({ name }) => {
      const value = config[name];
      return typeof value === "string" && looksLikeKey(value);
    });
    for (const { name } of keys) now.clear(name);
    setCleared((before) => {
      const stillEmpty = before.filter((name) => config[name] === "");
      const added = keys.map(({ name }) => name).filter((name) => !stillEmpty.includes(name));
      return added.length === 0 && stillEmpty.length === before.length
        ? before
        : [...stillEmpty, ...added];
    });
  }, [config]);

  // `attempt` makes Retry ask again for the same payload.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the payload says what changed
  useEffect(() => {
    if (!ready) return;
    const { exchange, fields, payload } = latest.current;
    const { config: settings } = JSON.parse(payload) as { config: ConfigValues };
    const names = fields.map(({ name }) => `config.${name}`);
    test.mutate(
      { body: { exchange: exchange?.key ?? "", config: settings } },
      {
        onSuccess: () => setOutcome({ key: payload, status: "passed" }),
        onError: (error) => {
          const [found] = fieldErrors(error, names);
          setOutcome(
            found
              ? {
                  key: payload,
                  status: "rejected",
                  message: found[1],
                }
              : { key: payload, status: "unreachable" },
          );
        },
      },
    );
  }, [payload, ready, attempt]);

  let status: CheckStatus = "none";
  if (gated) {
    if (!ready) status = "waiting";
    else if (outcome?.key === payload) status = outcome.status;
    else status = "checking";
  }

  const messages: Record<string, string> = { ...problems };
  for (const name of cleared) if (config[name] === "") messages[name] = KEY_MESSAGE;

  return {
    status,
    passed: status === "none" || status === "passed",
    messages,
    // What the exchange said about the settings, shown beside the check's result.
    rejection: status === "rejected" ? outcome?.message : undefined,
    retry: () => {
      setOutcome(null);
      setAttempt((count) => count + 1);
    },
  };
}
