/**
 * JSON schemas the API enforces on the grader, generator and vetter replies
 * (structured outputs, `output_config.format`). With one in place the reply is
 * always JSON of this shape, unless it is cut off at max_tokens or refused, so
 * the parse-and-retry paths only have those two cases left to handle.
 *
 * The schemas mirror the shapes spelled out in src/lib/prompts.ts, in the same
 * key order: the grading progress bar (src/lib/gradingProgress.ts) announces
 * each stage as its key appears in the stream, so the order matters.
 *
 * Structured outputs require `additionalProperties: false` on every object and
 * cannot express "any JSON value", so test arguments and expected values travel
 * as JSON-encoded strings and are decoded by the generate route.
 */
import type { OutputConfig } from "@anthropic-ai/sdk/resources/messages/messages";

type Schema = Record<string, unknown>;

const str: Schema = { type: "string" };
const strList: Schema = { type: "array", items: str };

/** An object whose every listed property is required. */
function obj(properties: Record<string, Schema>, optional: string[] = []): Schema {
  return {
    type: "object",
    properties,
    required: Object.keys(properties).filter((k) => !optional.includes(k)),
    additionalProperties: false,
  };
}

export function jsonFormat(schema: Schema): NonNullable<OutputConfig["format"]> {
  return { type: "json_schema", schema };
}

const score: Schema = { type: "integer", enum: [1, 2, 3, 4, 5] };

const criterion = obj({ score, commentary: str, voided: { type: "boolean" } });

export const ASSESSMENT_SCHEMA: Schema = obj({
  verdict: {
    type: "string",
    enum: [
      "strong_hire",
      "leaning_strong_hire",
      "hire",
      "leaning_hire",
      "neutral",
      "leaning_no_hire",
      "no_hire",
      "strong_no_hire",
    ],
  },
  headline: str,
  barJudgedAgainst: str,
  debrief: str,
  scores: obj({
    problemSolving: criterion,
    codeQuality: criterion,
    communication: criterion,
    testingRigor: criterion,
    complexityAnalysis: criterion,
  }),
  codeReview: obj({
    summary: str,
    correctness: str,
    complexity: str,
    readability: str,
    edgeCases: str,
    changeRequests: strList,
  }),
  timeline: {
    type: "array",
    items: obj({
      atMin: { type: "number" },
      what: str,
      signal: str,
      weight: { type: "string", enum: ["positive", "negative", "neutral"] },
    }),
  },
  strengths: strList,
  gaps: strList,
  coaching: strList,
  levelReadout: str,
  helpAdjustment: str,
  chargedHelp: {
    type: "array",
    items: obj({ atMin: { type: "number" }, what: str, request: str }),
  },
  concessionReadout: str,
});

const bothLanguages = obj({ python: str, javascript: str });

export const GENERATED_QUESTION_SCHEMA: Schema = obj(
  {
    id: str,
    title: str,
    prompt: str,
    difficulty: { type: "string", enum: ["easy", "medium", "hard"] },
    jobLevels: { type: "array", items: { type: "string", enum: ["intern", "entry", "mid", "senior", "staff"] } },
    roles: {
      type: "array",
      items: { type: "string", enum: ["general", "backend", "frontend", "data", "infra", "ml"] },
    },
    topics: strList,
    functionName: str,
    starter: bothLanguages,
    reference: bothLanguages,
    tests: {
      type: "array",
      items: obj({
        name: str,
        argsJson: { type: "string", description: "The positional arguments as one JSON array, encoded as a string." },
        expectedJson: { type: "string", description: "The expected return value as JSON, encoded as a string. \"null\" under validator comparison." },
        hidden: { type: "boolean" },
      }),
    },
    comparison: { type: "string", enum: ["exact", "sorted", "set", "approx", "validator"] },
    validator: bothLanguages,
    hints: strList,
    followUps: strList,
    optimal: obj({ time: str, space: str }),
  },
  ["validator"],
);

export function vettingSchema(described: boolean): Schema {
  const scores: Record<string, Schema> = {
    difficultyFit: score,
    levelFit: score,
    clarity: score,
    testCoverage: score,
    selfContained: score,
  };
  if (described) scores.matchesRequest = score;
  return obj({
    approved: { type: "boolean" },
    scores: obj(scores),
    assessedDifficulty: { type: "string", enum: ["easy", "medium", "hard"] },
    issues: strList,
    notes: str,
  });
}

/**
 * Turns the generator's string-encoded test values back into real JSON values,
 * so everything downstream sees `args` and `expected` as before. Each value
 * that does not decode is reported in `errors`, naming the test.
 */
export function decodeGeneratedTests(raw: unknown): { value: unknown; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { tests?: unknown }).tests)) {
    return { value: raw, errors };
  }
  const q = raw as { tests: unknown[] };
  const tests = q.tests.map((t, i) => {
    if (!t || typeof t !== "object" || !("argsJson" in t)) return t;
    const { argsJson, expectedJson, ...rest } = t as Record<string, unknown>;
    const label = typeof rest.name === "string" && rest.name ? `"${rest.name}"` : `#${i + 1}`;
    const decode = (s: unknown, field: string): unknown => {
      try {
        if (typeof s !== "string") throw new Error("not a string");
        return JSON.parse(s);
      } catch (e) {
        errors.push(`test ${label}: ${field} is not valid JSON (${e instanceof Error ? e.message : String(e)})`);
        return undefined;
      }
    };
    return { ...rest, args: decode(argsJson, "argsJson"), expected: decode(expectedJson, "expectedJson") };
  });
  return { value: { ...q, tests }, errors };
}
