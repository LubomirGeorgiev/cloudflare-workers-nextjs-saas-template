"use client";

import { useId, useRef, useState, type ComponentProps, type KeyboardEvent, type Ref } from "react";

import { Textarea } from "@/components/ui/textarea";
import type { MentionableAdmin } from "@/lib/admin-alerts/alert-comments";
import { cn } from "@/lib/utils";

import {
  filterMentionOptions,
  findMentionQuery,
  insertMentionToken,
  selectComposerKeyAction,
  type ComposerKeyAction,
  type MentionQuery,
} from "./composer-rules";

/**
 * A textarea that offers the live admins after `@`. Arrow keys, Enter, Tab, or a click put the
 * mention token in the text. Ctrl+Enter or Cmd+Enter calls `onSubmitShortcut`.
 */
export function MentionTextarea({
  value,
  onChange,
  onBlur,
  ref,
  admins,
  onSubmitShortcut,
  className,
  ...textareaProps
}: Omit<ComponentProps<"textarea">, "value" | "onChange" | "ref"> & {
  value: string;
  onChange: (value: string) => void;
  ref?: Ref<HTMLTextAreaElement>;
  admins: readonly MentionableAdmin[];
  onSubmitShortcut: () => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [mentionQuery, setMentionQuery] = useState<MentionQuery | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const listId = useId();
  const options = mentionQuery ? filterMentionOptions({ options: admins, query: mentionQuery.query }) : [];
  // The list can shrink while the admin types, so the stored index can point past its end.
  const activePosition = Math.max(0, Math.min(activeIndex, options.length - 1));
  const activeOption = options.at(activePosition);

  function setRefs(node: HTMLTextAreaElement | null) {
    textareaRef.current = node;
    if (typeof ref === "function") {
      ref(node);
    } else if (ref) {
      ref.current = node;
    }
  }

  function readQuery(element: HTMLTextAreaElement) {
    const next = findMentionQuery({ value: element.value, caret: element.selectionStart });

    if (next?.start !== mentionQuery?.start || next?.query !== mentionQuery?.query) {
      setMentionQuery(next);
      setActiveIndex(0);
    }
  }

  function choose(option: MentionableAdmin | undefined) {
    const element = textareaRef.current;

    if (!element || !mentionQuery || !option) {
      return;
    }

    const next = insertMentionToken({ value, mentionQuery, caret: element.selectionStart, userId: option.id });

    onChange(next.value);
    setMentionQuery(null);
    // The caret can move only after React writes the new value.
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(next.caret, next.caret);
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    const action = selectComposerKeyAction({
      key: event.key,
      hasOptions: options.length > 0,
      isModified: event.metaKey || event.ctrlKey,
    });

    if (!action) {
      return;
    }

    event.preventDefault();
    const handlers: Record<ComposerKeyAction, () => void> = {
      next: () => setActiveIndex((activePosition + 1) % options.length),
      previous: () => setActiveIndex((activePosition - 1 + options.length) % options.length),
      choose: () => choose(activeOption),
      // Only the list closes, not a dialog around the composer.
      close: () => {
        event.stopPropagation();
        setMentionQuery(null);
      },
      submit: onSubmitShortcut,
    };

    handlers[action]();
  }

  return (
    <div className="relative">
      <Textarea
        {...textareaProps}
        ref={setRefs}
        value={value}
        className={cn("min-h-24", className)}
        aria-autocomplete="list"
        aria-controls={options.length > 0 ? listId : undefined}
        aria-activedescendant={activeOption ? `${listId}-${activeOption.id}` : undefined}
        onChange={(event) => {
          onChange(event.target.value);
          readQuery(event.target);
        }}
        onSelect={(event) => readQuery(event.currentTarget)}
        onKeyDown={handleKeyDown}
        onBlur={(event) => {
          setMentionQuery(null);
          onBlur?.(event);
        }}
      />
      {options.length > 0 ? (
        <MentionList listId={listId} options={options} activeOption={activeOption} onChoose={choose} />
      ) : null}
    </div>
  );
}

function MentionList({
  listId,
  options,
  activeOption,
  onChoose,
}: {
  listId: string;
  options: readonly MentionableAdmin[];
  activeOption: MentionableAdmin | undefined;
  onChoose: (option: MentionableAdmin) => void;
}) {
  return (
    <ul
      id={listId}
      role="listbox"
      aria-label="Admins to mention"
      className="absolute inset-x-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
    >
      {options.map((option) => (
        <li
          key={option.id}
          id={`${listId}-${option.id}`}
          role="option"
          aria-selected={option === activeOption}
          className={cn(
            "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
            option === activeOption && "bg-accent text-accent-foreground",
          )}
          // Keeps the focus in the textarea, so the caret and the query stay.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChoose(option)}
        >
          <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">
            {option.initials}
          </span>
          <span className="min-w-0 truncate font-medium">{option.name}</span>
          {option.email ? <span className="min-w-0 truncate text-xs text-muted-foreground">{option.email}</span> : null}
        </li>
      ))}
    </ul>
  );
}
