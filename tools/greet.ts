import { z } from "zod";
import { defineTool } from "executor:app";

export default defineTool({
  description: "Greet someone by name",
  input: z.object({ name: z.string() }),
  async handler(input) {
    return { message: "Hello, " + input.name + "!" };
  },
});
