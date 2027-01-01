/**
 * The PDF editor: changes the text and pictures that are already in a
 * document, and adds text, pictures, signatures, drawings, marks and links.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { ToolProps } from '../registry';
import { recordHistory, useToolFiles } from '../../components/tool/helpers';
import { ErrorPanel, PasswordNote, ResultPanel, TaskProgress } from '../../components/tool/TaskPanels';
import { ToolShell } from '../../components/tool/ToolShell';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/Dialog';
import { Spinner } from '../../components/ui/Feedback';
import { useToast } from '../../components/ui/Toast';
import type { FileEntry } from '../../hooks/useFileList';
import { useHotkeys } from '../../hooks/useHotkeys';
import { useTask } from '../../hooks/useTask';
import { linkTarget, type EditorObject, type SignatureObject } from '../../pdf/engines/annotations';
import { describeError } from '../../pdf/errors';
import type { SignaturePlace } from '../../pdf/forms/model';
import { makeOutput, type OutputFile } from '../../services/export-service/download';
import { cn } from '../../utils/cn';
import { outputName } from '../../utils/filenames';
import type { DrawnLetters } from '../../utils/letterPicture';
import { loadImageAsset } from '../shared/imageAsset';
import { ContextBar } from './ContextBar';
import { BackToPage } from './controls';
import type { Item, ToolId } from './editor';
import type { Edits } from './edits';
import { FindBar, NOTHING_FOUND, type Found } from './FindBar';
import { useEditorState, useHasChanges, useLatest, useSession } from './hooks';
import { lookOf, placeOf, type LetteringLook } from './lettering';
import { LetteringDialog } from './LetteringDialog';
import { NOTE_KINDS, gistOf } from './noteKinds';
import { newId } from './objects';
import { PageList } from './PageList';
import { Pages } from './Pages';
import { saveSession, type Session } from './session';
import { SignaturePad } from './SignaturePad';
import { redrawn, signatureAt, signatureIn, type CapturedSignature } from './signing';
import { Toolbar, TopBar } from './Toolbar';
import { useStage } from './useStage';
import { ViewControls } from './ViewControls';

const PICTURES = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';
/** Longest side of an added picture, in pixels. */
const LARGEST_PICTURE = 3000;

/** Keys that choose a tool. */
const TOOL_KEYS: Record<string, ToolId> = { v: 'edit', t: 'text', d: 'draw', h: 'highlight', u: 'underline', r: 'rect', e: 'ellipse', l: 'line', a: 'arrow', w: 'whiteout', m: 'check', k: 'link' };

type Place = { page: number; x: number; y: number };

export function EditorWorkspace({ tool, initialFiles, mode = 'edit' }: ToolProps & { mode?: 'edit' | 'sign' }) {
  const files = useToolFiles(tool, initialFiles);
  const task = useTask<OutputFile[]>();
  const entry = files.ready[0];
  const { session, error, retry } = useSession(entry);
  const isChanged = useHasChanges(session);
  const chooser = useRef<HTMLInputElement>(null);
  /** Another PDF that was chosen while this one has changes. */
  const [next, setNext] = useState<File>();

  const open = (file: File): void => {
    task.reset();
    void files.add([file]);
  };
  const offer = (file: File): void => (isChanged ? setNext(file) : open(file));
  /** What was saved last, for trying it again. */
  const wasFinal = useRef(false);
  const save = (isFinal: boolean): void => {
    wasFinal.current = isFinal;
    void task.run(async ({ signal, progress }) => {
      const bytes = await saveSession(session!, isFinal, { signal, onProgress: progress });
      const outputs = [makeOutput(outputName(entry!.name, isFinal ? 'final' : mode === 'sign' ? 'signed' : 'edited'), bytes, 'pdf', { pageCount: entry!.pageCount })];
      recordHistory(tool, [entry!], outputs);
      return outputs;
    });
  };

  const bar = { tool, fileName: (entry ?? files.entries[0])?.name ?? '', saveLabel: mode === 'sign' ? 'Save signed PDF' : 'Save PDF', isChanged, onOpen: () => chooser.current?.click() };
  return (
    <ToolShell
      tool={tool}
      files={files}
      task={task}
      layout="workspace"
      leaveMessage={isChanged ? `Your changes to “${entry?.name}” are not saved yet and will be lost.` : null}
      result={
        task.result ? (
          <ResultPanel
            outputs={task.result}
            backLabel="Back to editing"
            onBack={task.reset}
            onStartOver={() => {
              task.reset();
              files.clear();
            }}
          >
            {entry?.password ? <PasswordNote tool={tool} files={files} isMade /> : null}
          </ResultPanel>
        ) : null
      }
    >
      {entry && session ? (
        <Workspace key={entry.id} session={session} entry={entry} mode={mode} bar={bar} onSave={save} onFile={offer}>
          {task.status === 'running' ? (
            <TaskProgress progress={task.progress} label={task.label} onCancel={task.cancel} title="Saving…" />
          ) : task.status === 'error' ? (
            <ErrorPanel error={task.error} onRetry={() => save(wasFinal.current)} onDismiss={task.reset} />
          ) : null}
        </Workspace>
      ) : (
        <>
          <TopBar {...bar} editor={undefined} isBusy isFinding={false} onFind={() => undefined} onSave={() => undefined} />
          <div className="grid flex-1 place-items-center bg-canvas p-6">
            {error !== undefined ? (
              <div className="w-full max-w-lg">
                <ErrorPanel error={error} onRetry={retry} />
              </div>
            ) : (
              <p className="flex items-center gap-2.5 text-sm text-fg-muted" role="status">
                <Spinner size={16} className="text-primary" /> Opening the PDF…
              </p>
            )}
          </div>
        </>
      )}
      <input
        ref={chooser}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        aria-label="Open another PDF"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) offer(file);
        }}
      />
      <ConfirmDialog
        open={next !== undefined}
        title="Open another PDF?"
        message={`Your changes to “${entry?.name}” are not saved yet and will be lost.`}
        confirmLabel="Open it"
        tone="danger"
        onCancel={() => setNext(undefined)}
        onConfirm={() => {
          setNext(undefined);
          open(next!);
        }}
      />
    </ToolShell>
  );
}

function Workspace({ session, entry, mode, bar, onSave, onFile, children }: {
  session: Session;
  entry: FileEntry;
  mode: 'edit' | 'sign';
  bar: { tool: ToolProps['tool']; fileName: string; saveLabel: string; isChanged: boolean; onOpen: () => void };
  onSave: (isFinal: boolean) => void;
  /** Another PDF was dropped. */
  onFile: (file: File) => void;
  /** Shown over the pages while the document is being saved. */
  children?: ReactNode;
}) {
  const { document: doc, editor } = session;
  const state = useEditorState(editor);
  const { selected, typing, lettering, missing, reveal } = state;
  const toast = useToast();
  const stage = useStage(doc, session.view);
  const root = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState<Found>(NOTHING_FOUND);
  const [isFinding, setFinding] = useState(false);
  /** Set while someone draws a signature: for a place of the form, instead of another one, or to put it anywhere. */
  const [pad, setPad] = useState<{ place?: SignaturePlace; old?: SignatureObject }>();
  /** The signature that was drawn last. It is used again. */
  const [signature, setSignature] = useState<CapturedSignature>();
  const adder = useRef<HTMLInputElement>(null);
  const replacer = useRef<HTMLInputElement>(null);
  const isBusy = !!children;

  const backToPage = useCallback((): void => {
    const page = editor.state.selected?.page ?? session.view.page;
    const target = root.current?.querySelector<HTMLElement>('[data-text-field]') ?? root.current?.querySelector<HTMLElement>(`[data-page="${page}"]`);
    target?.focus({ preventScroll: true });
  }, [editor, session]);

  // --- Adding pictures and signatures -------------------------------------------------

  /** Adds something with a given shape, in the middle of what can be seen or where it was dropped. */
  const place = (make: (page: { width: number; height: number }) => { width: number; height: number; object: (area: { x: number; y: number; w: number; h: number }) => EditorObject }, at: Place = stage.center()): void => {
    const page = doc.sizes[at.page]!;
    const { width, height, object } = make(page);
    const k = Math.min(1, page.width / width, page.height / height);
    const [w, h] = [width * k, height * k];
    const inside = (middle: number, size: number, length: number): number => Math.min(length - size, Math.max(0, middle - size / 2));
    editor.setTool('edit');
    editor.add(object({ x: inside(at.x, w, page.width), y: inside(at.y, h, page.height), w, h }));
    backToPage();
  };
  const load = async (file: File): Promise<{ id: string; width: number; height: number } | undefined> => {
    try {
      const picture = await loadImageAsset(file, LARGEST_PICTURE);
      const id = newId();
      doc.addPicture(id, picture);
      return { id, width: picture.width, height: picture.height };
    } catch (error) {
      toast.show(describeError(error).message, 'error');
      return undefined;
    }
  };
  const addPicture = async (file: File, at?: Place): Promise<void> => {
    const target = at ?? stage.center();
    const picture = await load(file);
    if (!picture) return;
    place(({ width }) => {
      const w = Math.min(0.4 * width, 0.75 * picture.width);
      return { width: w, height: (w * picture.height) / picture.width, object: (area) => ({ id: newId(), page: target.page, type: 'image', assetId: picture.id, opacity: 1, ...area }) };
    }, target);
  };
  const replacePicture = async (file: File): Promise<void> => {
    const picture = await load(file);
    if (picture) editor.replacePicture(picture.id, picture);
    backToPage();
  };

  // --- Words that no font can write -----------------------------------------------------

  /** The words look like the text that they were typed into, or the way they did before. */
  const lookOfWords = (): LetteringLook => {
    const picture = editor.object(selected!);
    return picture?.type === 'image' && picture.lettering ? { ...picture.lettering, size: placeOf(picture, picture.lettering).size } : lookOf(editor.looks(true)[0]!, editor.fonts());
  };
  const addWords = (text: string, { size, ...style }: LetteringLook, { bytes, url, width, height, left, depth }: DrawnLetters): void => {
    const assetId = newId();
    doc.addPicture(assetId, { kind: 'png', bytes, url, width: width * size, height: height * size });
    editor.addLettering({ assetId, size, width, lettering: { text, ...style, room: lettering!.room / size, left, height, depth } });
  };
  const leaveOut = (): void => {
    const { next, caret } = lettering!.input!;
    editor.type(next, caret, true);
  };
  // The page can have the keyboard again as soon as the dialog is gone.
  const isInDialog = lettering !== undefined;
  useEffect(() => (isInDialog ? backToPage : undefined), [isInDialog, backToPage]);

  // --- Signing ------------------------------------------------------------------------

  const show = (spot: SignaturePlace): void => stage.show(spot.page, spot.area);
  const placeSignature = (drawn: CapturedSignature, spot: SignaturePlace | undefined): void => {
    if (spot) {
      editor.setTool('edit');
      editor.add(signatureAt(spot, drawn));
      show(spot);
      backToPage();
      return;
    }
    const at = stage.center();
    place(({ width }) => {
      const w = Math.min(0.32 * width, 200);
      return { width: w, height: w / drawn.aspect, object: (area) => signatureIn(at.page, area, drawn) };
    }, at);
  };
  const signAt = (spot: SignaturePlace | undefined): void => (signature ? placeSignature(signature, spot) : setPad({ place: spot }));
  /** Signs the form where it has to be signed on the page in sight. Otherwise, the signature can go anywhere. */
  const sign = (): void => {
    const spot = editor.nextPlace(stage.page);
    signAt(spot?.page === stage.page ? spot : undefined);
  };
  const takeDrawn = (drawn: CapturedSignature): void => {
    setSignature(drawn);
    setPad(undefined);
    if (pad?.old) editor.replace(redrawn(pad.old, drawn, editor.placeOf({ page: pad.old.page, kind: 'object', id: pad.old.id })));
    else placeSignature(drawn, pad?.place);
  };
  const drawAgain = (): void => {
    const old = selected && editor.object(selected);
    if (old?.type === 'signature') setPad({ old });
  };
  const showPlace = (): void => {
    const spot = editor.nextPlace(stage.page);
    if (!spot) return;
    editor.showPlace(spot);
    show(spot);
  };

  const addDate = (): void => {
    const { page, x, y } = stage.center();
    editor.addText(page, x, y, new Date().toLocaleDateString());
    backToPage();
  };

  // Someone who came to sign wants to do that first.
  const isPrompted = useRef(state.edits.objects.length > 0);
  useEffect(() => {
    if (mode !== 'sign' || isPrompted.current) return;
    isPrompted.current = true;
    setPad({ place: editor.nextPlace() });
  }, [mode, editor]);

  // --- Saving -------------------------------------------------------------------------

  const save = (isFinal = false): void => {
    if (isBusy || !(bar.isChanged || isFinal)) return;
    const unfinished = unfinishedLink(state.edits);
    if (!unfinished) {
      onSave(isFinal);
      return;
    }
    editor.select(unfinished);
    const area = editor.bounds(unfinished);
    if (area) stage.show(unfinished.page, area);
    else stage.goTo(unfinished.page);
    toast.show('This link does not open anything yet. Enter a web or email address, or delete the link.', 'error');
  };

  useEffect(() => {
    if (missing.length) toast.show(`${missing.map((letter) => `“${letter}”`).join(', ')} can’t be written: none of the available fonts has ${missing.length > 1 ? 'these characters' : 'this character'}.`, 'error');
  }, [missing, toast]);

  // A new link needs an address.
  const newest = selected && editor.object(selected);
  const isEmptyLink = newest?.type === 'link' && newest.url === '' && selected?.id;
  useEffect(() => {
    if (isEmptyLink) root.current?.querySelector<HTMLInputElement>('[data-link-address]')?.focus();
  }, [isEmptyLink]);

  const latest = useLatest({ stage });
  /** Coming back from the saved file is no reason to go anywhere. */
  const revealed = useRef(reveal);
  useEffect(() => {
    if (!reveal || reveal === revealed.current) return;
    revealed.current = reveal;
    latest.current.stage.show(reveal.page, reveal.area);
  }, [reveal, latest]);

  // --- Keyboard -----------------------------------------------------------------------

  const nudge = (dx: number, dy: number) => () => editor.nudge(dx, dy);
  const isFree = !isBusy && !typing;
  useHotkeys({
    'mod+z': () => editor.undo(),
    'shift+mod+z': () => editor.redo(),
    'mod+y': () => editor.redo(),
    escape: () => editor.escape(),
    pageup: () => stage.goTo(stage.page - 1),
    pagedown: () => stage.goTo(stage.page + 1),
    i: () => adder.current?.click(),
    s: sign,
    ...Object.fromEntries(Object.entries(TOOL_KEYS).map(([key, id]) => [key, () => editor.setTool(id)])),
    ...(selected && {
      delete: () => editor.remove(),
      backspace: () => editor.remove(),
      'mod+d': () => editor.duplicate(),
      arrowleft: nudge(-1, 0),
      arrowright: nudge(1, 0),
      arrowup: nudge(0, -1),
      arrowdown: nudge(0, 1),
      'shift+arrowleft': nudge(-10, 0),
      'shift+arrowright': nudge(10, 0),
      'shift+arrowup': nudge(0, -10),
      'shift+arrowdown': nudge(0, 10),
    }),
  }, isFree);

  const commands = useLatest({ save, find: () => setFinding(true), addPicture, signAt, isBusy });
  const onSign = useCallback((spot: SignaturePlace) => commands.current.signAt(spot), [commands]);
  useEffect(() => {
    // These work everywhere, also while someone types.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || document.querySelector('dialog[open]')) return;
      const key = event.key.toLowerCase();
      if (key !== 'f' && key !== 's') return;
      event.preventDefault();
      if (key === 's') commands.current.save();
      else {
        commands.current.find();
        root.current?.querySelector<HTMLInputElement>('[data-find-bar] input')?.select();
      }
    };
    const onPaste = (event: ClipboardEvent): void => {
      const file = [...(event.clipboardData?.files ?? [])].find(({ type }) => type.startsWith('image/'));
      if (!file || commands.current.isBusy || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      void commands.current.addPicture(file);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
    };
  }, [commands]);

  // --- Dropping files -----------------------------------------------------------------

  const hasFiles = (event: DragEvent): boolean => event.dataTransfer.types.includes('Files');
  const onDrop = (event: DragEvent): void => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (!file || isBusy) return;
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      onFile(file);
      return;
    }
    const overlay = (event.target as Element).closest('[data-page]');
    const box = overlay?.getBoundingClientRect();
    const page = Number(overlay?.getAttribute('data-page'));
    const size = doc.sizes[page];
    void addPicture(file, box && size && { page, x: ((event.clientX - box.left) / box.width) * size.width, y: ((event.clientY - box.top) / box.height) * size.height });
  };

  const announcement = useMemo(() => describe(selected && !typing ? selected : undefined, session), [selected, typing, session]);
  const choose = (input: HTMLInputElement, take: (file: File) => Promise<void>): void => {
    const file = input.files?.[0];
    input.value = '';
    if (file) void take(file);
  };
  return (
    <BackToPage.Provider value={backToPage}>
      <div ref={root} className="@container flex min-h-0 flex-1 flex-col" onDragOver={(event) => hasFiles(event) && event.preventDefault()} onDrop={onDrop}>
        <TopBar {...bar} editor={editor} form={doc.form} isBusy={isBusy} isFinding={isFinding} onFind={() => setFinding(!isFinding)} onSave={() => save()} onFinalCopy={() => save(true)}>
          <Toolbar editor={editor} onImage={() => adder.current?.click()} onSignature={sign} />
        </TopBar>
        <ContextBar session={session} page={stage.page} onReplace={() => replacer.current?.click()} onDate={addDate} onRedraw={drawAgain} onShowPlace={showPlace} />
        <div className="relative flex min-h-0 flex-1 bg-surface-3/60 dark:bg-canvas" inert={isBusy}>
          {doc.pageCount > 1 ? <PageList session={session} docId={entry.id} page={stage.page} onGo={stage.goTo} /> : null}
          <div className="relative flex min-w-0 flex-1">
            <Pages session={session} stage={stage} matches={found.matches} current={found.current} onSign={onSign} />
            {isFinding ? (
              <FindBar
                session={session}
                page={stage.page}
                onFound={setFound}
                onClose={() => {
                  setFinding(false);
                  requestAnimationFrame(backToPage);
                }}
              />
            ) : null}
            <ViewControls stage={stage} pageCount={doc.pageCount} />
          </div>
        </div>
        <div className={cn('absolute inset-0 z-30 grid place-items-center bg-canvas/70 p-6 backdrop-blur-[2px]', !isBusy && 'hidden')}>
          <Card className="w-full max-w-md p-5">{children}</Card>
        </div>
        <p className="sr-only" role="status">
          {announcement}
        </p>
        <input ref={adder} type="file" accept={PICTURES} className="hidden" aria-label="Choose image to insert" onChange={(event) => choose(event.currentTarget, addPicture)} />
        <input ref={replacer} type="file" accept={PICTURES} className="hidden" aria-label="Choose another picture" onChange={(event) => choose(event.currentTarget, replacePicture)} />
        <SignaturePad open={pad !== undefined} onClose={() => setPad(undefined)} onUse={takeDrawn} />
        {lettering ? <LetteringDialog words={lettering} look={lookOfWords()} onClose={() => editor.closeLettering()} onLeaveOut={leaveOut} onUse={addWords} /> : null}
      </div>
    </BackToPage.Provider>
  );
}

/** A link that would not work in the saved file. */
function unfinishedLink({ objects, pages }: Edits): Item | undefined {
  const added = objects.find((object) => object.type === 'link' && !linkTarget(object.url));
  if (added) return { page: added.page, kind: 'object', id: added.id };
  return Object.entries(pages).flatMap(([page, { notes }]) =>
    Object.values(notes).flatMap(({ id, url, deleted }): Item[] => (url === undefined || deleted || linkTarget(url) ? [] : [{ page: Number(page), kind: 'note', id }])))[0];
}

const NAMES: Partial<Record<EditorObject['type'], string>> = { draw: 'Drawing', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', highlight: 'Marking', whiteout: 'Whiteout', mark: 'Mark', link: 'Link', image: 'Added picture', signature: 'Signature' };

/** What a screen reader says when something is selected. */
function describe(item: Item | undefined, { editor }: Session): string {
  if (!item) return '';
  const text = editor.shown(item)?.text.chars.map((char) => char.text).join('');
  if (text !== undefined) return `${editor.boxOf(item) ? 'Text box' : 'Text'} selected: ${text.slice(0, 120)}. Press Enter to edit it.`;
  const object = editor.object(item);
  if (object?.type === 'image' && object.lettering) return `Text as a picture selected: ${object.lettering.text.slice(0, 120)}. Press Enter to change it.`;
  const note = editor.note(item);
  const gist = note && gistOf(note)?.slice(0, 200);
  const name = note ? NOTE_KINDS[note.kind].name : ((object && NAMES[object.type]) ?? 'Picture');
  return `${name} selected${gist ? `: ${gist}` : ''}.${(note?.kind ?? object?.type) === 'link' ? ' Press Enter to change its address.' : ''}`;
}
