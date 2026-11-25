"use client";

/**
 * Phase 7 — Checklist template manager (§7).
 * Customize items, add categories (CUSTOM + the four defaults), toggle items,
 * bind a template to a strategy. Editing NEVER changes historical plan
 * snapshots — plans store their own answered checklist.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  CHECKLIST_CATEGORY_LABELS,
  CHECKLIST_CATEGORIES,
  type ChecklistCategory,
} from "@/lib/forex-planner";
import {
  saveChecklistTemplateAction,
  addChecklistItemAction,
  toggleChecklistItemAction,
  deleteChecklistItemAction,
  deleteChecklistTemplateAction,
} from "@/server/actions/forex-planner";
import type { ChecklistTemplateView } from "@/server/lib/forex-planner";

interface Props {
  templates: ChecklistTemplateView[];
  strategies: { id: string; name: string }[];
}

export function ForexPlannerChecklistManager({ templates, strategies }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  // New-template draft.
  const [draftName, setDraftName] = useState("");
  const [draftStrategyId, setDraftStrategyId] = useState("");
  const [draftItems, setDraftItems] = useState<{ category: ChecklistCategory; label: string }[]>([
    { category: "MARKET_CONDITIONS", label: "" },
  ]);
  const [newItemByTemplate, setNewItemByTemplate] = useState<Record<string, string>>({});

  const run = (fn: () => Promise<{ ok: boolean; message: string }>) => {
    startTransition(async () => {
      const res = await fn();
      setMessage(res.message);
      if (res.ok) router.refresh();
    });
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Templates drive the pre-trade checklist on every plan. Completion is a discipline aid —
        checking every box never guarantees a profitable trade.
      </p>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}

      {/* Existing templates */}
      <div className="grid gap-4 md:grid-cols-2">
        {templates.map((t) => (
          <Card key={t.id}>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center justify-between text-base">
                <span>
                  {t.name}
                  {t.isDefault && (
                    <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">
                      default
                    </span>
                  )}
                </span>
                {!t.isDefault && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => run(() => deleteChecklistTemplateAction(t.id))}
                  >
                    Delete
                  </Button>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <ul className="space-y-1">
                {t.items.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className={item.enabled ? "" : "text-muted-foreground line-through"}>
                      <span className="mr-2 rounded bg-muted px-1.5 py-0.5 text-xs">
                        {CHECKLIST_CATEGORY_LABELS[item.category as ChecklistCategory] ??
                          item.category}
                      </span>
                      {item.label}
                    </span>
                    <span className="flex gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={pending}
                        onClick={() => run(() => toggleChecklistItemAction(item.id, !item.enabled))}
                      >
                        {item.enabled ? "Disable" : "Enable"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={pending}
                        onClick={() => run(() => deleteChecklistItemAction(item.id))}
                      >
                        ✕
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="flex gap-2 pt-1">
                <Input
                  placeholder="New item label"
                  value={newItemByTemplate[t.id] ?? ""}
                  onChange={(e) => setNewItemByTemplate((m) => ({ ...m, [t.id]: e.target.value }))}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={pending || !(newItemByTemplate[t.id] ?? "").trim()}
                  onClick={() => {
                    const label = (newItemByTemplate[t.id] ?? "").trim();
                    if (!label) return;
                    setNewItemByTemplate((m) => ({ ...m, [t.id]: "" }));
                    run(() => addChecklistItemAction(t.id, "CUSTOM", label));
                  }}
                >
                  Add
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* New template */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">New checklist template</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="tpl-name">Template name</Label>
              <Input
                id="tpl-name"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="e.g. London sweep plan"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="tpl-strategy">Strategy (optional)</Label>
              <select
                id="tpl-strategy"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm"
                value={draftStrategyId}
                onChange={(e) => setDraftStrategyId(e.target.value)}
              >
                <option value="">— none —</option>
                {strategies.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="space-y-2">
            {draftItems.map((item, i) => (
              <div key={i} className="flex gap-2">
                <select
                  aria-label={`Category for item ${i + 1}`}
                  className="h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                  value={item.category}
                  onChange={(e) =>
                    setDraftItems((items) =>
                      items.map((it, idx) =>
                        idx === i ? { ...it, category: e.target.value as ChecklistCategory } : it,
                      ),
                    )
                  }
                >
                  {CHECKLIST_CATEGORIES.filter((c) => c !== "CUSTOM").map((c) => (
                    <option key={c} value={c}>
                      {CHECKLIST_CATEGORY_LABELS[c]}
                    </option>
                  ))}
                  <option value="CUSTOM">Custom</option>
                </select>
                <Input
                  placeholder="Item label"
                  value={item.label}
                  onChange={(e) =>
                    setDraftItems((items) =>
                      items.map((it, idx) => (idx === i ? { ...it, label: e.target.value } : it)),
                    )
                  }
                />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDraftItems((items) => items.filter((_, idx) => idx !== i))}
                >
                  ✕
                </Button>
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setDraftItems((items) => [...items, { category: "CUSTOM", label: "" }])
              }
            >
              + Add row
            </Button>
          </div>
          <Button
            disabled={pending || !draftName.trim() || draftItems.every((i) => !i.label.trim())}
            onClick={() => {
              const items = draftItems.filter((i) => i.label.trim());
              startTransition(async () => {
                const res = await saveChecklistTemplateAction({
                  name: draftName.trim(),
                  strategyId: draftStrategyId || null,
                  items,
                });
                setMessage(res.message);
                if (res.ok) {
                  setDraftName("");
                  setDraftStrategyId("");
                  setDraftItems([{ category: "MARKET_CONDITIONS", label: "" }]);
                  router.refresh();
                }
              });
            }}
          >
            Create template
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
