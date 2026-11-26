"use client";

/**
 * Phase 13 — Visual rule tree editor (spec §8): recursive AND/OR groups with
 * add / remove / duplicate / reorder conditions, nested groups (depth-limited),
 * catalog-driven parameter inputs, undo support. No code is written by users —
 * every condition is a registry entry; parameters render from ParamSpec.
 */
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getCondition, type ParamSpec } from "@/lib/strategy-builder/catalog";
import {
  MAX_GROUP_DEPTH,
  MAX_NESTED_GROUPS_PER_GROUP,
  type RuleCondition,
  type RuleGroup,
  type TfScope,
} from "@/lib/strategy-builder/types";

export interface CatalogEntry {
  key: string;
  category: string;
  label: string;
  params: Record<string, ParamSpec>;
}

export interface RuleTreeEditorProps {
  group: RuleGroup;
  onChange: (next: RuleGroup) => void;
  catalog: CatalogEntry[];
  depth: number;
  pathLabel: string;
  /** Timeframe scopes offered for conditions. */
  scopes?: TfScope[];
  htfAvailable: boolean;
}

let uidCounter = 0;
function uid(): string {
  uidCounter += 1;
  return `c${Date.now().toString(36)}${uidCounter}`;
}

export function RuleTreeEditor({
  group,
  onChange,
  catalog,
  depth,
  pathLabel,
  scopes = ["ENTRY"],
  htfAvailable,
}: RuleTreeEditorProps) {
  const categories = [...new Set(catalog.map((c) => c.category))];

  const updateCondition = (idx: number, patch: Partial<RuleCondition>): void => {
    const next = {
      ...group,
      conditions: group.conditions.map((c, i) => (i === idx ? { ...c, ...patch } : c)),
    };
    // Reset params when the type changes (param shapes differ per condition).
    if (patch.type) next.conditions[idx].params = {};
    onChange(next);
  };
  const addCondition = (): void => {
    if (group.conditions.length >= 15) return;
    const first = catalog[0];
    onChange({
      ...group,
      conditions: [
        ...group.conditions,
        { id: uid(), type: first.key, timeframe: "ENTRY", params: {} },
      ],
    });
  };
  const removeCondition = (idx: number): void => {
    onChange({ ...group, conditions: group.conditions.filter((_, i) => i !== idx) });
  };
  const duplicateCondition = (idx: number): void => {
    const copy = { ...group.conditions[idx], id: uid() };
    const arr = [...group.conditions];
    arr.splice(idx + 1, 0, copy);
    onChange({ ...group, conditions: arr });
  };
  const moveCondition = (idx: number, dir: -1 | 1): void => {
    const j = idx + dir;
    if (j < 0 || j >= group.conditions.length) return;
    const arr = [...group.conditions];
    [arr[idx], arr[j]] = [arr[j], arr[idx]];
    onChange({ ...group, conditions: arr });
  };
  const addSubgroup = (op: "AND" | "OR"): void => {
    if (depth >= MAX_GROUP_DEPTH || group.groups.length >= MAX_NESTED_GROUPS_PER_GROUP) return;
    onChange({
      ...group,
      groups: [...group.groups, { id: uid(), op, conditions: [], groups: [] }],
    });
  };
  const removeSubgroup = (idx: number): void => {
    onChange({ ...group, groups: group.groups.filter((_, i) => i !== idx) });
  };

  return (
    <div
      className={`rounded-md border p-3 ${depth === 1 ? "border-border" : "border-border/60 bg-muted/20"} ${group.op === "OR" ? "border-l-4 border-l-amber-500" : "border-l-4 border-l-emerald-600"}`}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Label className="text-xs">{pathLabel}</Label>
        <select
          aria-label={`${pathLabel} operator`}
          className="h-7 rounded border border-input bg-transparent px-1 text-xs"
          value={group.op}
          onChange={(e) => onChange({ ...group, op: e.target.value as "AND" | "OR" })}
        >
          <option value="AND">ALL must be true (AND)</option>
          <option value="OR">ANY can be true (OR)</option>
        </select>
        <span className="text-[10px] text-muted-foreground">
          {group.conditions.length} conditions · depth {depth}/{MAX_GROUP_DEPTH}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={addCondition}
          disabled={group.conditions.length >= 15}
        >
          + condition
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => addSubgroup("AND")}
          disabled={depth >= MAX_GROUP_DEPTH || group.groups.length >= MAX_NESTED_GROUPS_PER_GROUP}
        >
          + AND group
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => addSubgroup("OR")}
          disabled={depth >= MAX_GROUP_DEPTH || group.groups.length >= MAX_NESTED_GROUPS_PER_GROUP}
        >
          + OR group
        </Button>
      </div>
      {group.conditions.length === 0 && group.groups.length === 0 && (
        <p className="text-xs text-muted-foreground">
          Empty group — add conditions or nested groups.
        </p>
      )}
      <div className="space-y-2">
        {group.conditions.map((c, i) => {
          const def = getCondition(c.type);
          const cat = catalog.find((x) => x.key === c.type);
          return (
            <div
              key={c.id}
              className="flex flex-wrap items-end gap-2 rounded border border-border/50 bg-background/40 p-2"
            >
              <span className="w-5 text-[10px] text-muted-foreground">{i + 1}</span>
              <div>
                <Label className="text-[10px]">Category</Label>
                <select
                  aria-label={`Condition ${i + 1} category`}
                  className="h-8 rounded border border-input bg-transparent px-1 text-xs"
                  value={cat?.category ?? ""}
                  onChange={(e) => {
                    const first = catalog.find((x) => x.category === e.target.value);
                    if (first) updateCondition(i, { type: first.key, params: {} });
                  }}
                >
                  {categories.map((cat2) => (
                    <option key={cat2} value={cat2}>
                      {cat2}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label className="text-[10px]">Condition</Label>
                <select
                  aria-label={`Condition ${i + 1} type`}
                  className="h-8 max-w-56 rounded border border-input bg-transparent px-1 text-xs"
                  value={c.type}
                  onChange={(e) => updateCondition(i, { type: e.target.value, params: {} })}
                >
                  {catalog
                    .filter((x) => x.category === cat?.category)
                    .map((x) => (
                      <option key={x.key} value={x.key}>
                        {x.label}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <Label className="text-[10px]">Scope</Label>
                <select
                  aria-label={`Condition ${i + 1} timeframe scope`}
                  className="h-8 rounded border border-input bg-transparent px-1 text-xs"
                  value={c.timeframe}
                  onChange={(e) => updateCondition(i, { timeframe: e.target.value as TfScope })}
                >
                  {scopes.map((s) => (
                    <option key={s} value={s} disabled={s === "HTF" && !htfAvailable}>
                      {s === "HTF"
                        ? "HTF (higher timeframe)"
                        : s === "LTF"
                          ? "LTF (reserved)"
                          : "Entry timeframe"}
                    </option>
                  ))}
                </select>
              </div>
              {Object.entries(def?.params ?? {}).map(([name, spec]) => (
                <div key={name}>
                  <Label className="text-[10px]">{spec.label}</Label>
                  {spec.type === "bool" ? (
                    <select
                      aria-label={`Condition ${i + 1} ${name}`}
                      className="h-8 rounded border border-input bg-transparent px-1 text-xs"
                      value={String(c.params[name] ?? spec.default)}
                      onChange={(e) =>
                        updateCondition(i, {
                          params: { ...c.params, [name]: e.target.value === "true" },
                        })
                      }
                    >
                      <option value="true">true</option>
                      <option value="false">false</option>
                    </select>
                  ) : spec.type === "enum" ? (
                    <select
                      aria-label={`Condition ${i + 1} ${name}`}
                      className="h-8 rounded border border-input bg-transparent px-1 text-xs"
                      value={String(c.params[name] ?? spec.default)}
                      onChange={(e) =>
                        updateCondition(i, { params: { ...c.params, [name]: e.target.value } })
                      }
                    >
                      {(spec.options ?? []).map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Input
                      className="h-8 w-24 text-xs"
                      type="number"
                      value={String(c.params[name] ?? spec.default)}
                      min={spec.min}
                      max={spec.max}
                      step="any"
                      aria-label={`Condition ${i + 1} ${name}`}
                      onChange={(e) =>
                        updateCondition(i, {
                          params: {
                            ...c.params,
                            [name]: e.target.value === "" ? undefined : Number(e.target.value),
                          },
                        })
                      }
                    />
                  )}
                </div>
              ))}
              <div className="ml-auto flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-1 text-xs"
                  aria-label={`Move condition ${i + 1} up`}
                  onClick={() => moveCondition(i, -1)}
                >
                  ↑
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-1 text-xs"
                  aria-label={`Move condition ${i + 1} down`}
                  onClick={() => moveCondition(i, 1)}
                >
                  ↓
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-1 text-xs"
                  onClick={() => duplicateCondition(i)}
                >
                  Dup
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-1 text-xs text-red-600"
                  onClick={() => removeCondition(i)}
                >
                  ✕
                </Button>
              </div>
            </div>
          );
        })}
        {group.groups.map((sub, i) => (
          <div key={sub.id} className="relative">
            <RuleTreeEditor
              group={sub}
              catalog={catalog}
              depth={depth + 1}
              pathLabel={`${pathLabel} ▸ ${sub.op} group ${i + 1}`}
              scopes={scopes}
              htfAvailable={htfAvailable}
              onChange={(next) =>
                onChange({ ...group, groups: group.groups.map((g, gi) => (gi === i ? next : g)) })
              }
            />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="absolute right-1 top-1 h-6 px-1 text-xs text-red-600"
              onClick={() => removeSubgroup(i)}
            >
              ✕ remove group
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
