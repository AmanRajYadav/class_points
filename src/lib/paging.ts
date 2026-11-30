import { PostgrestError } from "@supabase/supabase-js";
import { supabase } from "./supabase";

/**
 * Reading a whole table, however long it gets.
 *
 * Supabase answers one request with at most 1,000 rows and says nothing about
 * the rest. On 22 Nov 2026, at 5:48 pm, the points table got its 1,001st row.
 * From then on every load silently left some rows out, and which rows were
 * missing changed from one load to the next. Totals jumped between 1,200 and
 * 300, and a tap on a missing row wiped whatever else that day held.
 *
 * So anything that can grow past a page is read through here, never with a
 * bare select().
 */
export const PAGE_SIZE = 1000;

type Result<Row> = { data: Row[]; error: null } | { data: null; error: PostgrestError };

/**
 * Every row of `table` that `narrow` lets through, in id order.
 *
 * `columns` must include `id`. Pages continue after the last id read rather
 * than by row number, so a row added or removed between two pages can neither
 * repeat nor hide another one.
 */
export async function selectAll<Row extends { id: string }>(
  table: string,
  columns: string,
  // The query builder's type changes with every filter added to it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  narrow: (query: any) => any = (query) => query
): Promise<Result<Row>> {
  const rows: Row[] = [];
  let last: string | null = null;

  for (;;) {
    let query = narrow(supabase.from(table).select(columns, { count: "exact" }));
    if (last !== null) query = query.gt("id", last);

    const { data, error, count } = await query.order("id", { ascending: true }).limit(PAGE_SIZE);
    if (error) return { data: null, error };

    const page = (data ?? []) as Row[];
    rows.push(...page);

    // `count` is how many rows were still to come when this page was read, this
    // page included. Comparing with it, instead of with PAGE_SIZE, stays right
    // even if the server's own limit is ever set lower than ours.
    if (page.length === 0 || (typeof count === "number" && page.length >= count)) {
      return { data: rows, error: null };
    }
    last = page[page.length - 1].id;
  }
}
