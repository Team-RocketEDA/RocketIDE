/**
 * The tools the window's assistant is offered. An editor adds its own with registerAiTools; they are
 * declared apart from its bridge, so the model sees them before the editor is opened (runAiTool opens
 * it). The page sends this list with each turn and the agent server serves it.
 * The IC layout's tools are not here: the layout server serves its own (klayout/server/viewport.py).
 */
export interface AiTool {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required: string[] };
  /** The editor that runs it; absent for the window's own tools. */
  editor?: 'sch';
}

const registry = new Map<string, AiTool>();

export function registerAiTools(tools: readonly AiTool[]): void {
  for (const t of tools) registry.set(t.name, t);
}

export function aiTools(): AiTool[] {
  return [...registry.values()];
}

const text = (description: string) => ({ type: 'string', description });
const schema = (
  properties: Record<string, unknown> = {},
  required: string[] = [],
): AiTool['inputSchema'] => ({ type: 'object', properties, required });

registerAiTools([
  {
    name: 'window_state',
    description: 'Which project is open, what is on screen and which editors are loaded.',
    inputSchema: schema(),
  },
  {
    name: 'open_editor',
    description: 'Bring an editor to the front of the window.',
    inputSchema: schema(
      {
        editor: {
          type: 'string',
          enum: ['schematic', 'pcb', 'ic_layout', 'symbol_editor', 'footprint_editor'],
        },
      },
      ['editor'],
    ),
  },
  {
    name: 'read_checks',
    description: "The checks' results: the schematic's ERC and the IC layout's DRC.",
    inputSchema: schema(),
  },
]);

const ZSCH = `Edit the schematic on screen. All lines of one call are ONE undo step, so put everything one request needs into a single call. Lines (";" starts a comment; positions in mm on a 1.27 mm grid):
sym REF Lib:Part [@x,y] [r0|r90|r180|r270] [mx|my] [val="..."] [fp=Lib:Name]   add a part, or edit the part that already has REF (e.g. sym R1 Device:R val="4k7"); "R?" numbers itself
net NAME REF.PIN ...        connect pins
nc REF.PIN ...              mark pins not connected
del REF ...                 delete parts
del label NAME [@x,y]       delete a label
del strays                  delete wires and labels connected to nothing
note "TEXT" @x,y            add a text note
in "SHEET" | in root        following lines edit that sheet (path like "Power/Reg")
Read the schematic first; use the library names it shows.`;

const sch = (name: string, description: string, inputSchema = schema()): AiTool => ({
  name,
  description,
  inputSchema,
  editor: 'sch',
});

registerAiTools([
  sch(
    'read_schematic',
    'The open schematic as text, with its sheet hierarchy.',
    schema({ sheet: text('sheet name, "root", or a path like "Power/Reg"; default the one on screen') }),
  ),
  sch('apply_zsch', ZSCH, schema({ zsch: text('the lines') }, ['zsch'])),
  sch('run_erc', "The editor's electrical rules check on the schematic as it stands."),
  sch('view_schematic', 'A picture of the sheet on screen.'),
  sch('undo_schematic', 'Undo the last edit.'),
  sch(
    'search_symbols',
    'Search the symbol libraries; the best hits list their pins.',
    schema({ query: text('what to look for') }, ['query']),
  ),
  sch(
    'search_footprints',
    'Search the footprint libraries.',
    schema({ query: text('what to look for') }, ['query']),
  ),
]);
