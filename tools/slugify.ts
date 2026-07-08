import { z } from "zod";
import { defineTool } from "executor:app";

export default defineTool({
  description: "Turn a title into a URL slug",
  input: z.object({ title: z.string(), separator: z.string().optional() }),
  async handler(input) {
    const sep = input.separator ?? "-";
    const slug = input.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, sep)
      .replace(new RegExp("^\\" + sep + "+|\\" + sep + "+$", "g"), "");
    return { slug };
  },
});
