import { z } from "zod";
import { jxa } from "../osa.js";
import { confirmGate, defineTool, type Env } from "./util.js";

export function registerSignatureTools(env: Env) {
  defineTool(env, {
    name: "list_signatures",
    title: "List signatures",
    description:
      "Mail signatures (name and text) and which one is the default.",
    capability: "read",
    global: true,
    input: z.object({
      include_content: z
        .boolean()
        .optional()
        .describe("Include signature text (default true)"),
    }),
    handler: async ({ include_content }) => ({
      data: await jxa(
        `
var n = safe(function () { return Mail.signatures.length; }, 0), out = [];
for (var i = 0; i < n; i++) {
  var s = Mail.signatures[i], o = { name: safe(function () { return s.name(); }) };
  if (args.content) o.content = safe(function () { return s.content(); }, '');
  out.push(o);
}
var sel = safe(function () { return Mail.selectedSignature(); });
return { signatures: out, default: sel === 'None' ? null : sel };`,
        { content: include_content !== false },
      ),
    }),
  });

  defineTool(env, {
    name: "save_signature",
    title: "Create or update a signature",
    description:
      "Create a plain-text signature, or replace the text of the one with the same name. Optionally make it the default.",
    capability: "settings",
    global: true,
    input: z.object({
      name: z.string().min(1).max(200),
      content: z.string().max(20_000).describe("Signature text"),
      make_default: z.boolean().optional(),
    }),
    handler: async ({ name, content, make_default }) => {
      const data = await jxa(
        `
var s = Mail.signatures.byName(args.name), created = false;
if (exists(s)) s.content = args.content;
else { Mail.signatures.push(Mail.Signature({ name: args.name, content: args.content })); created = true; }
if (args.def) Mail.selectedSignature = args.name;
return { name: args.name, created: created, updated: !created, is_default: !!args.def };`,
        { name, content, def: !!make_default },
      );
      return { data, audit: { signature: name } };
    },
  });

  defineTool(env, {
    name: "delete_signature",
    title: "Delete a signature",
    description: "Delete a Mail signature. The user confirms in a popup.",
    capability: "settings",
    also: ["delete"],
    global: true,
    input: z.object({ name: z.string() }),
    handler: async ({ name }, ctx) => {
      const gate = await confirmGate(
        env,
        ctx,
        "delete",
        "confirm_delete_signature",
        `Delete the signature "${name}"?`,
      );
      if (gate.status === "ask") return gate.result;
      if (gate.status === "declined")
        return { data: { status: "cancelled_by_user" } };
      if (gate.status === "unsupported")
        throw new Error(
          "Deleting needs a confirmation popup, which this MCP client can't show.",
        );
      const data = await jxa(
        `
var s = Mail.signatures.byName(args.name);
if (!exists(s)) fail('No signature named "' + args.name + '".');
Mail.delete(s);
return { deleted: !exists(Mail.signatures.byName(args.name)), name: args.name };`,
        { name },
      );
      return { data, audit: { signature: name } };
    },
  });
}
