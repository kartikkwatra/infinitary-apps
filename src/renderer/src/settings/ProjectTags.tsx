import * as m from "@shared/i18n/messages.generated";
import type { TagSuggestionRefusal } from "@shared/tagSuggestion";
import { byTagName, type ProjectTagChange, type ProjectTagView, sameTagName } from "@shared/tags";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { mainMessageRefusal } from "../app/composer";
import { useShellStore } from "../app/store";
import { useProjectTagsSave } from "../app/useProjectTags";
import { Button, Input } from "../design";
import { ProjectTagCheck } from "./ProjectTagCheck";
import { RowTitle } from "./RowTitle";
import { SettingError } from "./settingRows";
import { allSaid, rowAt, rowOf, type SettingDraw } from "./settingSave";

/**
 * The rows inside a project page's Tags box (design skill
 * components/projects/ProjectPage; docs/task-tags.md): one row per tag,
 * alphabetical, with Edit and Remove, then Add a tag. Edit and Add open a
 * form in the row's place; Remove turns its row into one question that
 * names how many tasks lose the tag, with Cancel focused so Enter never
 * removes. An edit and a removal show at the press, and one that was not
 * made puts the row back with why; Edit then opens on the words typed. A new
 * tag's id is the first mate's computer's, so its form waits for it. Escape inside a form or a question puts the row back, and goes
 * no further, so the page stays open. Under the rows, Check existing tasks
 * (`ProjectTagCheck`) offers to check a tag just added or newly described;
 * with no tags, Suggest tags leads Add a tag instead (`useSuggestTags`).
 */

type Phase =
  | { kind: "rest" }
  | { kind: "editing"; tagId: string | null }
  | { kind: "asking"; tagId: string };

type TagWords = { name: string; description: string };

/** Where a new tag says why it was not added; an edit or a removal says so at its tag's id. */
const ADDING = "adding";

const ROW_STYLE = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "var(--space-3)",
  padding: "10px 0",
  borderTop: "1px solid var(--line-1)",
  flexWrap: "wrap",
} as const;

export function ProjectTags({
  projectId,
  projectName,
}: {
  projectId: string;
  projectName: string;
}) {
  const { value, saved, errors, working, save, orSay } = useProjectTagsSave(projectId);
  const tags = value ?? [];
  const [phase, setPhase] = useState<Phase>({ kind: "rest" });
  const suggest = useSuggestTags(projectId, projectName);
  const suggesting = tags.length === 0 && phase.kind === "rest";
  const [addError, setAddError] = useState<string | null>(null);
  const adding = working?.includes(ADDING) ?? false;
  // The words of each edit that was not made, for its form to open on again.
  const [unmade, setUnmade] = useState<Readonly<Record<string, TagWords>>>({});
  // A refused tag someone else removed meanwhile has no row to say why on.
  const rowless = allSaid(
    ...Object.entries(errors ?? {}).flatMap(([at, said]) =>
      at !== ADDING && at === rowOf(at) && !tags.some((tag) => tag.id === at) ? [said] : [],
    ),
  );
  // The tag just added or newly described, which Check existing tasks offers to ask alone.
  const [offer, setOffer] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // Where the keyboard lands once a form or a question closes: its row's
  // Edit, or Add a tag after a removal. The target waits here until a
  // render draws it.
  const focusNext = useRef<{ tagId: string | null } | null>(null);
  useEffect(() => {
    const wanted = focusNext.current;
    if (!wanted || phase.kind !== "rest") return;
    const target = box.current?.querySelector<HTMLElement>(
      wanted.tagId ? `[data-project-tag="${wanted.tagId}"] [data-tag-edit]` : "[data-tag-add]",
    );
    if (!target) return;
    focusNext.current = null;
    target.focus();
  });
  const settle = (tagId: string | null) => {
    focusNext.current = { tagId };
    setPhase({ kind: "rest" });
    setAddError(null);
    if (tagId) setUnmade(({ [tagId]: _, ...others }) => others);
  };

  const change = (asked: ProjectTagChange, draw: SettingDraw<ProjectTagView[]>, at: string) =>
    save(async () => (await window.infinitary.projects.tags(asked)).tags, draw, at);

  const edit = async (tag: ProjectTagView, words: TagWords) => {
    settle(tag.id);
    const described = words.description !== tag.description;
    const made = await change(
      {
        op: "edit",
        tagId: tag.id,
        ...(words.name !== tag.name ? { name: words.name } : {}),
        ...(described ? { description: words.description } : {}),
      },
      (now) => now.map((one) => (one.id === tag.id ? { ...one, ...words } : one)).sort(byTagName),
      rowAt(tag.id, "edit"),
    );
    if (!made) setUnmade((others) => ({ ...others, [tag.id]: words }));
    else if (described) setOffer(tag.id);
  };

  const remove = async (tag: ProjectTagView) => {
    settle(null);
    const made = await change(
      { op: "remove", tagId: tag.id },
      (now) => now.filter((one) => one.id !== tag.id),
      rowAt(tag.id, "remove"),
    );
    if (made) setOffer((offered) => (offered === tag.id ? null : offered));
  };

  const add = async (words: TagWords) => {
    setAddError(null);
    const asked: ProjectTagChange = { op: "add", projectId, ...words };
    const answer: { tags: ProjectTagView[] } = { tags: [] };
    try {
      await orSay(
        save(
          async () => {
            answer.tags = (await window.infinitary.projects.tags(asked)).tags;
            return answer.tags;
          },
          undefined,
          ADDING,
        ),
        ADDING,
      );
    } catch (caught) {
      setAddError(caught instanceof Error ? caught.message : String(caught));
      return;
    }
    const added = answer.tags.find((tag) => sameTagName(tag.name, words.name));
    settle(added?.id ?? null);
    if (added) setOffer(added.id);
  };

  const closeOnEscape = (tagId: string | null) => (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || adding) return;
    event.preventDefault();
    event.stopPropagation();
    settle(tagId);
  };

  return (
    <div ref={box} data-project-tags={projectId}>
      {!suggesting && (
        <div style={ROW_STYLE}>
          <RowTitle title={m.settingsProjectsTagsLabel()} />
        </div>
      )}
      {tags.map((tag) =>
        phase.kind === "editing" && phase.tagId === tag.id ? (
          <TagForm
            key={tag.id}
            tag={tag}
            words={unmade[tag.id]}
            tags={tags}
            busy={false}
            error={errors?.[tag.id]}
            onKeyDown={closeOnEscape(tag.id)}
            onCancel={() => settle(tag.id)}
            onSave={(name, description) => void edit(tag, { name, description })}
          />
        ) : phase.kind === "asking" && phase.tagId === tag.id ? (
          // Its own key, so React mounts the question afresh: reusing the
          // row's buttons would leave focus on the pressed Remove, now the
          // question's Remove, and a second Enter would remove the tag.
          // biome-ignore lint/a11y/noStaticElementInteractions: Escape from either of the question's buttons answers Cancel.
          <div
            key={`${tag.id}:asking`}
            data-project-tag={tag.id}
            data-project-tag-asking
            style={ROW_STYLE}
            onKeyDown={closeOnEscape(tag.id)}
          >
            <div style={{ minWidth: 0, flex: 1, fontSize: "var(--text-sm)", color: "var(--fg-2)" }}>
              {tag.tasks === 0
                ? m.settingsProjectsTagsRemoveQuestionNone({ name: tag.name })
                : m.settingsProjectsTagsRemoveQuestion({ name: tag.name, count: tag.tasks })}
            </div>
            <span style={{ display: "flex", gap: 8, flexShrink: 0 }}>
              <Button variant="secondary" size="sm" autoFocus onClick={() => settle(tag.id)}>
                {m.settingsProjectsTagsCancel()}
              </Button>
              <Button
                variant="danger"
                size="sm"
                data-tag-remove-confirm
                onClick={() => void remove(tag)}
              >
                {m.settingsProjectsTagsRemove()}
              </Button>
            </span>
          </div>
        ) : (
          <div key={tag.id} data-project-tag={tag.id} style={ROW_STYLE}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: "var(--text-sm)", fontWeight: 500, color: "var(--fg-1)" }}>
                {tag.name}
                <span
                  style={{
                    fontFamily: "var(--font-ui)",
                    fontSize: "var(--text-sm)",
                    fontWeight: 400,
                    color: "var(--fg-3)",
                    marginInlineStart: "var(--space-2)",
                  }}
                >
                  {m.settingsProjectsTagsTasks({ count: tag.tasks })}
                </span>
              </div>
              <div
                style={{
                  fontSize: "var(--text-xs)",
                  color: "var(--fg-3)",
                  overflowWrap: "anywhere",
                }}
              >
                {tag.description}
              </div>
              <SettingError error={errors?.[tag.id]} surface="project-tags" />
            </div>
            <span style={{ display: "flex", gap: 4, flexShrink: 0 }}>
              <Button
                variant="ghost"
                size="sm"
                data-tag-edit
                aria-label={m.settingsProjectsTagsEditNamed({ name: tag.name })}
                disabled={phase.kind !== "rest"}
                onClick={() => setPhase({ kind: "editing", tagId: tag.id })}
              >
                {m.settingsProjectsTagsEdit()}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                data-tag-remove
                aria-label={m.settingsProjectsTagsRemoveNamed({ name: tag.name })}
                disabled={phase.kind !== "rest"}
                onClick={() => setPhase({ kind: "asking", tagId: tag.id })}
              >
                {m.settingsProjectsTagsRemove()}
              </Button>
            </span>
          </div>
        ),
      )}
      <SettingError error={rowless} surface="project-tags" />
      {phase.kind === "editing" && phase.tagId === null ? (
        <TagForm
          tags={tags}
          busy={adding}
          error={addError}
          onKeyDown={closeOnEscape(null)}
          onCancel={() => settle(null)}
          onSave={(name, description) => void add({ name, description })}
        />
      ) : (
        <div style={ROW_STYLE}>
          {suggesting && (
            <div data-project-tags-empty="">
              <RowTitle
                title={m.settingsProjectsTagsLabel()}
                note={`${m.settingsProjectsTagsEmpty()} ${m.settingsProjectsTagsSuggestHint()}`}
              />
            </div>
          )}
          <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {suggesting && (
              <Button
                variant="secondary"
                size="sm"
                data-tag-suggest
                pending={suggest.busy}
                disabled={suggest.held !== null}
                onClick={() => void suggest.press()}
              >
                {m.settingsProjectsTagsSuggest()}
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              data-tag-add
              disabled={phase.kind !== "rest"}
              onClick={() => setPhase({ kind: "editing", tagId: null })}
            >
              {m.settingsProjectsTagsAdd()}
            </Button>
          </span>
          {suggesting && (suggest.held || suggest.refusal) && (
            <div style={{ flexBasis: "100%" }}>
              {suggest.held && (
                <div
                  data-tag-suggest-line
                  style={{ fontSize: "var(--text-xs)", color: "var(--fg-3)" }}
                >
                  {suggest.held}
                </div>
              )}
              <SettingError error={suggest.refusal} surface="project-tags-suggest" />
            </div>
          )}
        </div>
      )}
      {tags.length > 0 && (
        <ProjectTagCheck
          projectId={projectId}
          tags={saved ?? []}
          only={tags.find((tag) => tag.id === offer) ?? null}
          onDone={() => setOffer(null)}
        />
      )}
    </div>
  );
}

/**
 * Suggest tags (docs/task-tags.md, "Suggesting tags"): while a project has
 * no tags, one press asks the first mate for some. The home sends the
 * person's words as their own message, with a note the press adds, and the
 * window goes home, where the first mate answers on a card. It is held
 * while the main message is, and the quiet line under it says why.
 */
function useSuggestTags(projectId: string, projectName: string) {
  const held = useShellStore(mainMessageRefusal);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const press = async () => {
    if (held !== null || busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      const result = await window.infinitary.projects.suggestTags({
        projectId,
        words: m.settingsProjectsTagsSuggestWords({ project: projectName }),
      });
      if (result.ok) useShellStore.getState().focusMainMessage();
      else setRefusal(suggestRefusalWords(result.refused, projectName));
    } catch {
      // An older home answers an unknown request; nothing was sent either way.
      setRefusal(m.settingsProjectsTagsSuggestNotSent());
    } finally {
      setBusy(false);
    }
  };
  return { held, busy, refusal, press };
}

function suggestRefusalWords(refused: TagSuggestionRefusal, project: string): string {
  if (refused === "removed") return m.settingsProjectsTagsSuggestRemoved({ project });
  if (refused === "tagged") return m.settingsProjectsTagsSuggestTagged({ project });
  if (refused === "starting") return m.settingsProjectsTagsSuggestStarting();
  return m.settingsProjectsTagsSuggestUnknown();
}

/**
 * A tag's name and which tasks qualify, for a new tag or one being edited.
 * Both are required, and a name another tag of the project has, in any
 * case, is refused here in the person's words before anything is sent.
 */
function TagForm({
  tag,
  words,
  tags,
  busy,
  error,
  onKeyDown,
  onCancel,
  onSave,
}: {
  tag?: ProjectTagView;
  /** What it opens on in place of the tag's own words. */
  words?: TagWords | undefined;
  tags: readonly ProjectTagView[];
  busy: boolean;
  error: string | null | undefined;
  onKeyDown: (event: KeyboardEvent) => void;
  onCancel: () => void;
  onSave: (name: string, description: string) => void;
}) {
  const [name, setName] = useState(words?.name ?? tag?.name ?? "");
  const [description, setDescription] = useState(words?.description ?? tag?.description ?? "");
  const [refusal, setRefusal] = useState<string | null>(null);
  const submit = () => {
    const wantedName = name.trim();
    const wantedDescription = description.trim();
    const taken = tags.find((other) => other.id !== tag?.id && sameTagName(other.name, wantedName));
    const refused = !wantedName
      ? m.settingsProjectsTagsNeedsName()
      : !wantedDescription
        ? m.settingsProjectsTagsNeedsDescription()
        : taken
          ? m.settingsProjectsTagsNameTaken({ name: taken.name })
          : null;
    setRefusal(refused);
    if (refused) return;
    if (tag && wantedName === tag.name && wantedDescription === tag.description) onCancel();
    else onSave(wantedName, wantedDescription);
  };
  return (
    <form
      data-project-tag={tag?.id}
      data-project-tag-form={tag ? "edit" : "add"}
      style={{ ...ROW_STYLE, alignItems: "stretch", flexDirection: "column", gap: 8 }}
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) submit();
      }}
    >
      <Input
        autoFocus
        aria-label={m.settingsProjectsTagsName()}
        placeholder={m.settingsProjectsTagsName()}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Input
        aria-label={m.settingsProjectsTagsDescription()}
        placeholder={m.settingsProjectsTagsDescriptionExample()}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <SettingError error={refusal ?? error} surface="project-tags" />
      <span style={{ display: "flex", gap: 8 }}>
        <Button type="submit" variant="secondary" size="sm" pending={busy}>
          {m.settingsProjectsTagsSave()}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          {m.settingsProjectsTagsCancel()}
        </Button>
      </span>
    </form>
  );
}
