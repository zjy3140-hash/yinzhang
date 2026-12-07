export type Shape =
  | "kv"
  | "json"
  | "csv"
  | "markdown-table"
  | "prose"
  | "unknown";

export type HitSource = "format" | "rule" | "label" | "user" | "model";

export type TunerName = "builtin" | "model" | "user";

export interface FieldDef {
  key: string;
  labels: string[];
}

export interface SlotBinding {
  slot: string;
  field: string;
}

export interface SpanHint {
  field: string;
  quote: string;
}

export interface InterfacePatch {
  situationId: string;
  tuner: TunerName;
  addFields: FieldDef[];
  labelMap: Record<string, string>;
  slotBindings: SlotBinding[];
  spanHints: SpanHint[];
}

export interface StructureSummary {
  filename: string;
  extension: string;
  lineCount: number;
  shape: Shape;
  labelsFound: string[];
  placeholders: string[];
  situationId: string;
}

export interface FieldHit {
  key: string;
  value: string;
  start: number;
  end: number;
  source: HitSource;
  fileName: string;
}

export interface UnresolvedLine {
  fileName: string;
  text: string;
  label?: string;
  valueText: string;
  start: number;
  end: number;
}

export interface Conflict {
  key: string;
  hits: FieldHit[];
}

export interface Profile {
  id: string;
  label: string;
  fileName: string;
  fields: Record<string, FieldHit>;
  conflicts: Conflict[];
  unresolved: UnresolvedLine[];
  situationId: string;
}

export interface PackOverride {
  addFields: FieldDef[];
  labelMap: Record<string, string>;
  slotBindings: SlotBinding[];
}

export interface SituationView {
  id: string;
  title: string;
  shape: Shape;
  labels: string[];
  pack: SituationPack;
}

export interface SituationPack {
  id: string;
  title: string;
  shape: Shape;
  fields: FieldDef[];
  labelMap: Record<string, string>;
  slotBindings: SlotBinding[];
  skippedSlots: string[];
}

export interface TextDocument {
  name: string;
  text: string;
}

export interface TemplateDocument {
  name: string;
  kind: "text" | "docx";
  text: string;
  bytes?: Uint8Array;
}

export interface FileNotice {
  name: string;
  level: "error" | "info";
  message: string;
}

export interface RenderedFile {
  id: string;
  name: string;
  kind: "text" | "docx";
  text: string;
  filled: string[];
  missing: string[];
  values: Record<string, string>;
  sourceBytes?: Uint8Array;
}

export interface ManualHit {
  fileName: string;
  start: number;
  end: number;
  field: string;
  value: string;
}

export interface FieldChoice {
  key: string;
  value: string;
}

export interface Workspace {
  situations: SituationView[];
  profiles: Profile[];
  outputs: RenderedFile[];
  notices: FileNotice[];
}
