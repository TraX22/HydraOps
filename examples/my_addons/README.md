# Example add-ons

An add-on of your own is a folder inside `my_addons/`, in the data folder of your installation, with an `index.ts` (or `index.js`) that exports one or more tools:

```ts
import { z } from "zod";

export const myTool = {
  name: "my_tool",                          // snake_case, unique
  description: "What it does (the model reads this to decide when to use it)",
  schema: z.object({                        // the arguments the model passes
    text: z.string().describe("What this argument is"),
  }),
  // What the tool can do, for the approval of actions (see docs/en/13-security.md).
  // A tool that declares nothing is treated as both.
  risk: { readsExternal: false, sensitive: false },
  execute: async ({ text }: { text: string }) => {
    return `result: ${text}`;               // a string, or JSON.stringify(...)
  },
};
```

To try the example, copy its folder:

```
my_addons/
  get_current_time/
    index.ts
```

- Add-ons are loaded when HydraOps starts: restart it after adding or editing one.
- They show in the **Add-ons** view as "Custom", each with its switch.
- An agent uses a tool only if its `tools.md` names it (`- my_tool`).
- `zod` and what Node.js brings are available to import.
- Your add-ons are your code and run unrestricted.

`my_addons/` belongs to you: in an installation from source Git ignores it, so what you keep there never stands in the way of the **Update** button.

The manual has more: [Add-ons & MCP](../../docs/en/08-addons.md).
