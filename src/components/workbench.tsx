"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import JSZip from "jszip";
import { isFieldKey } from "@/lib/catalog";
import { fillDocx, readDocxText } from "@/lib/docx";
import { collectPlaceholders } from "@/lib/fill";
import { checkTuner, DEFAULT_TUNER_URL, requestModelPatch } from "@/lib/model-client";
import { mergeFieldDefs } from "@/lib/patch";
import { composePack, emptyOverride, interfaceLines, openWorkspace } from "@/lib/pipeline";
import { summarizeDocument } from "@/lib/parse";
import {
  SAMPLE_DOCX_NAME,
  SAMPLE_INFO,
  SAMPLE_INFO_NAME,
  SAMPLE_TEMPLATE,
  SAMPLE_TEMPLATE_NAME,
  buildSampleDocx,
} from "@/lib/sample";
import { clearOverrides, loadOverrides, saveOverrides } from "@/lib/storage";
import type {
  FieldHit,
  PackOverride,
  Profile,
  TemplateDocument,
  TextDocument,
  UnresolvedLine,
} from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

const SKIP = "__rulan_skip__";
const SOURCE: Record<FieldHit["source"], string> = {
  format: "格式",
  rule: "规则",
  label: "标签",
  user: "手工",
  model: "模型",
};

interface InfoFile extends TextDocument {
  id: string;
  note?: string;
}

interface TemplateFile extends TemplateDocument {
  id: string;
}

let fileSeq = 0;
function nextId(): string {
  fileSeq += 1;
  return `file-${fileSeq}`;
}

export function Workbench() {
  const [documents, setDocuments] = useState<InfoFile[]>([]);
  const [templates, setTemplates] = useState<TemplateFile[]>([]);
  const [overrides, setOverrides] = useState<Record<string, PackOverride>>({});
  const [ready, setReady] = useState(false);
  const [hints, setHints] = useState<{ field: string; quote: string }[]>([]);
  const [manual, setManual] = useState<
    { fileName: string; start: number; end: number; field: string; value: string }[]
  >([]);
  const [choices, setChoices] = useState<{ key: string; value: string }[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [modelNote, setModelNote] = useState("正在连接本机小模型…");
  const [modelTone, setModelTone] = useState<"busy" | "ok" | "wait" | "error">("busy");
  const [link, setLink] = useState<{ model: string | null }>({ model: null });
  const seenTunes = useRef(new Set<string>());
  const overridesRef = useRef(overrides);
  const [includeText, setIncludeText] = useState(false);
  const [localError, setLocalError] = useState("");
  const [drag, setDrag] = useState<"info" | "template" | null>(null);
  const [newField, setNewField] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    // 服务端渲染时读不到 localStorage。挂载后再取，避免和首屏不一致。
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 只在客户端恢复本机接口
    setOverrides(loadOverrides());
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    saveOverrides(overrides);
  }, [overrides, ready]);

  useEffect(() => {
    overridesRef.current = overrides;
  }, [overrides]);

  useEffect(() => {
    let stop = false;
    const look = () => {
      void checkTuner(DEFAULT_TUNER_URL)
        .then((health) => {
          if (stop) return;
          setLink({ model: health.model });
          if (!health.model) {
            setModelTone("wait");
            setModelNote("规则识别可用。本机小模型就绪后，放入资料会自动调整接口。");
          }
        })
        .catch(() => {
          if (stop) return;
          setLink({ model: null });
          setModelTone("wait");
          setModelNote("规则识别可用。本机小模型就绪后，放入资料会自动调整接口。");
        });
    };
    look();
    const timer = window.setTimeout(look, 1500);
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [documents.length]);

  const workspace = useMemo(
    () =>
      openWorkspace({
        documents,
        templates,
        overrides,
        hints,
        manual,
        choices,
      }),
    [documents, templates, overrides, hints, manual, choices],
  );

  const situation =
    workspace.situations.find((item) => item.id === activeId) ?? workspace.situations[0];
  const placeholders = useMemo(
    () => [...new Set(templates.flatMap((template) => collectPlaceholders(template.text)))],
    [templates],
  );
  useEffect(() => {
    if (!link.model || !documents.length) return;
    const jobs = documents.filter((document) => {
      const key = `${document.id}:${fingerprint(document.text)}:${placeholders.join("\n")}`;
      return !seenTunes.current.has(key);
    });
    if (!jobs.length) return;
    let cancel = false;
    const modelName = link.model;
    void (async () => {
      setModelTone("busy");
      setModelNote(`正在用 ${modelName} 看资料…`);
      for (const document of jobs) {
        const key = `${document.id}:${fingerprint(document.text)}:${placeholders.join("\n")}`;
        if (cancel || seenTunes.current.has(key)) continue;
        try {
          const { structure } = summarizeDocument(document.name, document.text);
          structure.placeholders = placeholders;
          const pack = composePack(
            structure.shape,
            structure.labelsFound,
            structure.situationId,
            placeholders,
            overridesRef.current[structure.situationId],
          );
          const result = await requestModelPatch({
            url: DEFAULT_TUNER_URL,
            situationId: structure.situationId,
            structure,
            text: document.text,
            fields: pack.fields,
          });
          if (cancel) return;
          seenTunes.current.add(key);
          setOverrides((current) => {
            const prev = current[structure.situationId] ?? emptyOverride();
            return {
              ...current,
              [structure.situationId]: {
                addFields: mergeFieldDefs(prev.addFields, result.patch.addFields),
                labelMap: { ...result.patch.labelMap, ...prev.labelMap },
                slotBindings: mergeSlots(result.patch.slotBindings, prev.slotBindings),
              },
            };
          });
          if (result.patch.spanHints.length) {
            setHints((current) => mergeHints(current, result.patch.spanHints));
          }
        } catch (error) {
          if (!cancel) {
            setModelTone("error");
            setModelNote(error instanceof Error ? error.message : "小模型这次没有调成。规则识别仍然可用。");
          }
          return;
        }
      }
      if (!cancel) {
        setModelTone("ok");
        setModelNote(`已连上 ${link.model}，并按资料调整了接口。`);
      }
    })();
    return () => {
      cancel = true;
    };
  }, [link.model, documents, placeholders]);

  async function ingest(list: FileList | File[], kind: "info" | "template") {
    const errors: string[] = [];
    for (const file of [...list]) {
      if (file.size > 2 * 1024 * 1024) {
        errors.push(`${file.name} 超过 2 MB`);
        continue;
      }
      const docx = file.name.toLowerCase().endsWith(".docx");
      try {
        if (docx) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const text = await readDocxText(bytes);
          if (kind === "template") {
            setTemplates((current) => [
              ...current,
              { id: nextId(), name: file.name, kind: "docx", text, bytes },
            ]);
          } else {
            setDocuments((current) => [
              ...current,
              { id: nextId(), name: file.name, text, note: "已从 Word 取出文字" },
            ]);
          }
          continue;
        }
        const text = await file.text();
        if (kind === "template") {
          setTemplates((current) => [...current, { id: nextId(), name: file.name, kind: "text", text }]);
        } else {
          setDocuments((current) => [...current, { id: nextId(), name: file.name, text }]);
        }
      } catch {
        errors.push(`${file.name} 没有读出来`);
      }
    }
    setLocalError(errors.join("；"));
  }

  async function loadSample() {
    if (
      (documents.length || templates.length) &&
      !window.confirm("用虚构示例替换当前页面上的资料？本机保存的字段对应还在。")
    ) {
      return;
    }
    const bytes = await buildSampleDocx();
    const text = await readDocxText(bytes);
    setDocuments([{ id: nextId(), name: SAMPLE_INFO_NAME, text: SAMPLE_INFO }]);
    setTemplates([
      { id: nextId(), name: SAMPLE_TEMPLATE_NAME, kind: "text", text: SAMPLE_TEMPLATE },
      { id: nextId(), name: SAMPLE_DOCX_NAME, kind: "docx", text, bytes },
    ]);
    setManual([]);
    setChoices([]);
    setHints([]);
    setLocalError("");
    seenTunes.current.clear();
  }

  function clearPage() {
    setDocuments([]);
    setTemplates([]);
    setManual([]);
    setChoices([]);
    setHints([]);
    setLocalError("");
    seenTunes.current.clear();
  }

  function patchOverride(id: string, update: (current: PackOverride) => PackOverride) {
    setOverrides((current) => {
      const prev = current[id] ?? emptyOverride();
      return { ...current, [id]: update(prev) };
    });
  }

  function setLabel(id: string, label: string, field: string) {
    patchOverride(id, (current) => ({
      ...current,
      labelMap: { ...current.labelMap, [label]: field === SKIP ? "" : field },
    }));
  }

  function setSlot(id: string, slot: string, field: string) {
    patchOverride(id, (current) => ({
      ...current,
      slotBindings: [
        ...current.slotBindings.filter((binding) => binding.slot !== slot),
        { slot, field: field === SKIP ? "" : field },
      ],
    }));
  }

  function addField(id: string) {
    const key = newField.trim();
    if (!isFieldKey(key)) {
      setLocalError("字段名用 1 到 32 个字，不要空格。");
      return;
    }
    patchOverride(id, (current) => ({
      ...current,
      addFields: mergeFieldDefs(current.addFields, [{ key, labels: [key] }]),
    }));
    setNewField("");
    setLocalError("");
  }

  function assignLine(profile: Profile, line: UnresolvedLine, field: string) {
    if (field === SKIP) return;
    if (line.label) {
      const doc = documents.find((item) => item.name === line.fileName);
      const id = doc
        ? summarizeDocument(doc.name, doc.text).structure.situationId
        : profile.situationId;
      setLabel(id, line.label, field);
      return;
    }
    setManual((current) => [
      ...current.filter((hit) => !(hit.fileName === line.fileName && hit.start === line.start)),
      {
        fileName: line.fileName,
        start: line.start,
        end: line.end,
        field,
        value: line.valueText.slice(0, 200),
      },
    ]);
  }

  function exportInterface() {
    const texts: Record<string, string> = {};
    if (includeText) {
      for (const document of documents) {
        const id = summarizeDocument(document.name, document.text).structure.situationId;
        const block = `# ${document.name}\n${document.text}`;
        texts[id] = texts[id] ? `${texts[id]}\n\n${block}` : block;
      }
    }
    const body = interfaceLines(
      workspace.situations.map((item) => item.pack),
      includeText ? texts : undefined,
    );
    downloadBlob(
      new Blob([body], { type: "application/jsonl" }),
      includeText ? "rulan-interface.local.jsonl" : "rulan-interface.jsonl",
    );
  }

  async function downloadFilled() {
    setDownloading(true);
    try {
      const zip = new JSZip();
      for (const output of workspace.outputs) {
        if (output.kind === "docx" && output.sourceBytes) {
          const filled = await fillDocx(output.sourceBytes, output.values);
          zip.file(output.name, filled.bytes);
        } else {
          zip.file(output.name, output.text);
        }
      }
      const blob = await zip.generateAsync({ type: "blob" });
      downloadBlob(blob, "入栏-已填写.zip");
    } catch {
      setLocalError("有一份 Word 没有写成功。");
    } finally {
      setDownloading(false);
    }
  }

  const step = !documents.length ? 1 : !templates.length ? 2 : 3;

  return (
    <div className="flex flex-1 flex-col">
      <div className="h-1 bg-primary" />
      <header className="border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs tracking-[0.2em] text-primary">本机批量写入</p>
            <h1 className="font-serif text-4xl text-foreground">入栏</h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
              把个人资料按位置写进多份文件。识别和写入都在这台浏览器里完成，小模型只能按情况提交接口补丁。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => void loadSample()}>
              载入虚构示例
            </Button>
            <Button type="button" variant="ghost" onClick={clearPage} disabled={!documents.length && !templates.length}>
              清空页面
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-6">
        <ol className="grid gap-2 text-sm sm:grid-cols-3">
          <Step n={1} current={step} title="放入资料" detail="txt、csv、json、markdown 或 Word" />
          <Step n={2} current={step} title="核对接口" detail="标签、字段、占位符的对应" />
          <Step n={3} current={step} title="写入副本" detail="原文件不动，下载新文件" />
        </ol>

        {localError ? (
          <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
            {localError}
          </p>
        ) : null}

        <div className="grid gap-4 lg:grid-cols-3">
          <Card>
            <CardHeader>
              <CardTitle>资料</CardTitle>
              <CardDescription>可以一次放进多份。表格会按行各成一套，单份文件会合并成一套。</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <DropZone
                kind="info"
                active={drag === "info"}
                onDrag={setDrag}
                onFiles={(files) => void ingest(files, "info")}
                idle="点击选择，或把资料拖到这里"
                hint="支持 txt、md、csv、json、docx"
              />
              {documents.length ? (
                <ul className="flex flex-col gap-2">
                  {documents.map((document) => (
                    <li key={document.id} className="flex items-start justify-between gap-3 rounded-lg border px-3 py-2">
                      <span>
                        <span className="block text-sm">{document.name}</span>
                        {document.note ? <span className="text-xs text-muted-foreground">{document.note}</span> : null}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setDocuments((current) => current.filter((item) => item.id !== document.id))}
                      >
                        移除
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm leading-6 text-muted-foreground">还没有资料。示例里的「示例甲」是虚构的，用来看流程。</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>这一情况的接口</CardTitle>
              <CardDescription>小模型改的是这里的对应关系，不直接改文件。</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {situation ? (
                <>
                  {workspace.situations.length > 1 ? (
                    <Select value={situation.id} onValueChange={setActiveId}>
                      <SelectTrigger className="w-full" aria-label="选择情况">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {workspace.situations.map((item) => (
                          <SelectItem key={item.id} value={item.id}>
                            {item.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <p className="text-sm">{situation.title}</p>
                  )}

                  {situation.labels.length ? (
                    <div className="flex flex-col gap-2">
                      {situation.labels.map((label) => (
                        <MappingRow
                          key={label}
                          from={label}
                          value={situation.pack.labelMap[label] || SKIP}
                          fields={situation.pack.fields.map((field) => field.key)}
                          onChange={(field) => setLabel(situation.id, label, field)}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm leading-6 text-muted-foreground">
                      这是自由文本。手机、邮箱、身份证会按格式提取。其余句子在下面手工归入字段，或让本机小模型标出原文片段。
                    </p>
                  )}

                  {placeholders.length ? (
                    <div className="flex flex-col gap-2">
                      <p className="text-xs text-muted-foreground">模板占位符</p>
                      {placeholders.map((slot) => (
                        <MappingRow
                          key={slot}
                          from={`{{${slot}}}`}
                          value={
                            situation.pack.skippedSlots.includes(slot)
                              ? SKIP
                              : situation.pack.slotBindings.find((binding) => binding.slot === slot)?.field || SKIP
                          }
                          fields={situation.pack.fields.map((field) => field.key)}
                          onChange={(field) => setSlot(situation.id, slot, field)}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">放入带 {"{{姓名}}"} 的模板后，这里会出现占位符对应。</p>
                  )}

                  <form
                    className="flex gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      addField(situation.id);
                    }}
                  >
                    <Label className="sr-only" htmlFor="new-field">
                      新字段名
                    </Label>
                    <Input
                      id="new-field"
                      value={newField}
                      onChange={(event) => setNewField(event.target.value)}
                      placeholder="加一个字段，例如籍贯"
                    />
                    <Button type="submit" variant="secondary">
                      加入
                    </Button>
                  </form>
                </>
              ) : (
                <p className="text-sm leading-6 text-muted-foreground">放入资料后，会按文件形态生成一套可调整的字段接口。</p>
              )}

              <p
                className={`border-t pt-3 text-xs leading-5 ${modelTone === "error" ? "text-destructive" : "text-muted-foreground"}`}
                aria-live="polite"
              >
                {modelNote}
              </p>

              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="include-text" className="text-xs leading-5 text-muted-foreground">
                  导出时包含原文。文件里会有个人资料，只留在本机。
                </Label>
                <Switch id="include-text" checked={includeText} onCheckedChange={setIncludeText} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={exportInterface}
                  disabled={!workspace.situations.length}
                >
                  导出接口
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmClear(true)}>
                  清除本机对应
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>模板</CardTitle>
              <CardDescription>用 {"{{姓名}}"} 标出要写入的位置。生成的是新文件。</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <DropZone
                kind="template"
                active={drag === "template"}
                onDrag={setDrag}
                onFiles={(files) => void ingest(files, "template")}
                idle="点击选择，或把模板拖到这里"
                hint="支持 txt、md、docx"
              />
              {templates.length ? (
                <ul className="flex flex-col gap-2">
                  {templates.map((template) => (
                    <li key={template.id} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
                      <span className="text-sm">{template.name}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setTemplates((current) => current.filter((item) => item.id !== template.id))}
                      >
                        移除
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm leading-6 text-muted-foreground">还没有模板。Word 里被拆开的 {"{{姓名}}"} 也会拼回来再替换。</p>
              )}
            </CardContent>
          </Card>
        </div>

        {workspace.notices.length ? (
          <ul className="flex flex-col gap-2">
            {workspace.notices.map((notice) => (
              <li
                key={`${notice.name}-${notice.message}`}
                className={`rounded-lg border px-3 py-2 text-sm ${
                  notice.level === "error" ? "border-destructive/40 text-destructive" : "text-muted-foreground"
                }`}
              >
                {notice.name}：{notice.message}
              </li>
            ))}
          </ul>
        ) : null}

        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="font-serif text-2xl">核对</h2>
              <p className="text-sm text-muted-foreground">这些值只在当前页面里，刷新就会消失。字段对应可以留在这台浏览器。</p>
            </div>
            <Button type="button" onClick={() => void downloadFilled()} disabled={!workspace.outputs.length || downloading}>
              {downloading ? "正在打包…" : "下载全部副本"}
            </Button>
          </div>
          {workspace.profiles.some((profile) => profile.conflicts.length) ? (
            <p className="text-sm text-destructive">还有未选定的冲突，那些位置会留空。</p>
          ) : null}

          {workspace.profiles.length ? (
            <div className="grid gap-4 lg:grid-cols-2">
              {workspace.profiles.map((profile) => (
                <ProfileCard
                  key={profile.id}
                  profile={profile}
                  fields={[
                    ...new Set(
                      workspace.situations.flatMap((item) => item.pack.fields.map((field) => field.key)),
                    ),
                  ]}
                  onChoose={(key, value) =>
                    setChoices((current) => [...current.filter((choice) => choice.key !== key), { key, value }])
                  }
                  onAssign={(line, field) => assignLine(profile, line, field)}
                />
              ))}
            </div>
          ) : (
            <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
              核对区会列出识别出的字段。冲突和没归类的句子会停在这里，等你选定再写入。
            </p>
          )}
        </section>

        <section className="flex flex-col gap-3 pb-8">
          <h2 className="font-serif text-2xl">副本预览</h2>
          {workspace.outputs.length ? (
            <div className="grid gap-4">
              {workspace.outputs.map((output) => (
                <Card key={output.id}>
                  <CardHeader>
                    <CardTitle className="text-base">{output.name}</CardTitle>
                    <CardDescription>
                      已写入 {output.filled.length} 处
                      {output.missing.length ? `，仍空着 ${output.missing.join("、")}` : ""}
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-3 font-mono text-sm leading-6">
                      {output.text}
                    </pre>
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">放入资料和模板后，预览会出现在这里。</p>
          )}
        </section>
      </main>

      <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>清除本机保存的字段对应？</DialogTitle>
            <DialogDescription>只删除标签和占位符的对应关系。页面上的资料本来就不会被保存。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmClear(false)}>
              留下
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                clearOverrides();
                setOverrides({});
                setConfirmClear(false);
              }}
            >
              清除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Step({ n, current, title, detail }: { n: number; current: number; title: string; detail: string }) {
  const active = current === n;
  const done = current > n;
  return (
    <li className={`rounded-lg border px-3 py-2 ${active ? "border-primary bg-card" : done ? "bg-card" : "bg-card/70"}`}>
      <span className="text-xs text-primary">0{n}</span>
      <span className="mt-1 block text-sm">{title}</span>
      <span className="block text-xs text-muted-foreground">{detail}</span>
    </li>
  );
}

function DropZone({
  kind,
  active,
  onDrag,
  onFiles,
  idle,
  hint,
}: {
  kind: "info" | "template";
  active: boolean;
  onDrag: (kind: "info" | "template" | null) => void;
  onFiles: (files: FileList) => void;
  idle: string;
  hint: string;
}) {
  return (
    <label
      className={`flex cursor-pointer flex-col gap-1 rounded-lg border border-dashed px-3 py-5 text-center ${
        active ? "border-primary bg-accent" : "hover:bg-muted/60"
      }`}
      onDragOver={(event) => {
        event.preventDefault();
        onDrag(kind);
      }}
      onDragLeave={() => onDrag(null)}
      onDrop={(event) => {
        event.preventDefault();
        onDrag(null);
        if (event.dataTransfer.files.length) onFiles(event.dataTransfer.files);
      }}
    >
      <span className="text-sm">{idle}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
      <input
        className="sr-only"
        type="file"
        multiple
        accept={kind === "template" ? ".txt,.md,.docx,text/plain" : ".txt,.md,.csv,.json,.docx,text/plain"}
        onChange={(event) => {
          if (event.target.files?.length) onFiles(event.target.files);
          event.target.value = "";
        }}
      />
    </label>
  );
}

function MappingRow({
  from,
  value,
  fields,
  onChange,
}: {
  from: string;
  value: string;
  fields: string[];
  onChange: (field: string) => void;
}) {
  const options = fields.includes(value) || value === SKIP ? fields : [...fields, value];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-2">
      <span className="truncate text-sm" title={from}>
        {from}
      </span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="w-full" aria-label={`${from} 的字段`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={SKIP}>不写入</SelectItem>
          {options.map((field) => (
            <SelectItem key={field} value={field}>
              {field}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function ProfileCard({
  profile,
  fields,
  onChoose,
  onAssign,
}: {
  profile: Profile;
  fields: string[];
  onChoose: (key: string, value: string) => void;
  onAssign: (line: UnresolvedLine, field: string) => void;
}) {
  const hits = Object.values(profile.fields);
  const options = [...new Set([...fields, ...hits.map((hit) => hit.key)])];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{profile.label}</CardTitle>
        <CardDescription>{profile.fileName}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {hits.length ? (
          <ul className="flex flex-col gap-2">
            {hits.map((hit) => (
              <li key={hit.key} className="flex items-start justify-between gap-3">
                <span>
                  <span className="block text-xs text-muted-foreground">{hit.key}</span>
                  <span className="font-mono text-sm break-all">{hit.value}</span>
                </span>
                <Badge variant="secondary">{SOURCE[hit.source]}</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">还没有确定的字段。</p>
        )}
        {profile.conflicts.map((conflict) => (
          <div key={conflict.key} className="rounded-lg border border-destructive/30 p-3">
            <p className="text-sm">「{conflict.key}」有几个不同的值，选定一个再写入。</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {conflict.hits.map((hit) => (
                <Button
                  key={`${hit.fileName}-${hit.value}`}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onChoose(conflict.key, hit.value)}
                >
                  {hit.value}
                </Button>
              ))}
            </div>
          </div>
        ))}
        {profile.unresolved.map((line) => (
          <div key={`${line.fileName}-${line.start}`} className="flex flex-col gap-2 rounded-lg bg-muted px-3 py-2">
            <p className="text-sm break-words">{line.text}</p>
            <Select onValueChange={(field) => onAssign(line, field)}>
              <SelectTrigger className="w-full" aria-label="把这句归入字段">
                <SelectValue placeholder="归入字段" />
              </SelectTrigger>
              <SelectContent>
                {options.map((field) => (
                  <SelectItem key={field} value={field}>
                    {field}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function fingerprint(text: string): string {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) | 0;
  }
  return String(hash);
}

function mergeHints(
  current: { field: string; quote: string }[],
  incoming: { field: string; quote: string }[],
) {
  const seen = new Set(current.map((hint) => `${hint.field}:${hint.quote}`));
  const next = [...current];
  for (const hint of incoming) {
    const key = `${hint.field}:${hint.quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(hint);
  }
  return next;
}

function mergeSlots(
  current: { slot: string; field: string }[],
  incoming: { slot: string; field: string }[],
) {
  const map = new Map(current.map((binding) => [binding.slot, binding.field]));
  for (const binding of incoming) map.set(binding.slot, binding.field);
  return [...map].map(([slot, field]) => ({ slot, field }));
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}
