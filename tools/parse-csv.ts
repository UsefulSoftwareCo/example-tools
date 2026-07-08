import { Effect, JSONSchema, Schema } from "effect";
import { defineTool, type JsonObject } from "executor:app";

const Row = Schema.Struct({
  name: Schema.NonEmptyString,
  email: Schema.String.pipe(Schema.pattern(/^[^@\s]+@[^@\s]+\.[^@\s]+$/)),
  age: Schema.optional(Schema.NumberFromString),
});

const Input = Schema.Struct({
  csv: Schema.String.annotations({
    description: "CSV text with a name,email[,age] header row",
  }),
  delimiter: Schema.optional(Schema.String),
});

const decodeInput = Schema.decodeUnknown(Input);
const decodeRow = Schema.decodeUnknown(Row);

export default defineTool({
  description: "Parse and validate a CSV of people into typed rows",
  input: JSONSchema.make(Input) as unknown as JsonObject,
  async handler(raw) {
    const program = Effect.gen(function* () {
      const { csv, delimiter = "," } = yield* decodeInput(raw);
      const [header, ...lines] = csv.trim().split("\n");
      const columns = (header ?? "").split(delimiter).map((column) => column.trim());
      const rows = [];
      const errors = [];
      for (const [index, line] of lines.entries()) {
        const cells = line.split(delimiter).map((cell) => cell.trim());
        const record = Object.fromEntries(columns.map((column, i) => [column, cells[i]]));
        const parsed = yield* Effect.either(decodeRow(record));
        if (parsed._tag === "Right") rows.push(parsed.right);
        else errors.push({ line: index + 2, message: String(parsed.left) });
      }
      return { rows, errors, total: lines.length };
    });
    return Effect.runPromise(program);
  },
});
