"use client";

import { useCallback, useState } from "react";
import {
  Badge,
  Card,
  CardHeader,
  CardList,
  CardListItem,
  EmptyState,
  ErrorState,
  Button,
  ButtonLink,
  FilterBar,
  PageHeader,
  Pagination,
  SearchInput,
  StatusPill,
  StripStat,
  SummaryStrip,
  Table,
  TableSkeleton,
  TableWrap,
  TBody,
  TD,
  THead,
  TR,
} from "@/app/_components/ui";
import Link from "next/link";
import { apiGet, useLoad } from "@/app/_lib/api";
import { CreateStaffDialog } from "@/app/_components/CreateStaffDialog";
import { ManagerAssign, useManagerCache } from "@/app/_components/ManagerAssign";
import { IconUsers } from "@/app/_components/icons";

type Instructor = {
  id: string;
  universityId: string;
  employeeCode: string | null;
  user: { name: string; email: string; isActive: boolean };
  university: { name: string; timezone: string };
  manager: { id: string; employeeCode: string | null; name: string } | null;
  /** What they teach — the column the client's monthly sheet prints. */
  /** Assigned to them — what the client's report prints. */
  category: { code: string; label: string } | null;
  /** Counted from their entries. Evidence for whoever assigns the above. */
  stream: { code: string; label: string } | null;
};

type InstructorsResponse = {
  instructors: Instructor[];
  page: number;
  limit: number;
  total: number;
  hasMore: boolean;
};

export default function AdminInstructorsPage() {
  // One cache for every row, so the directory fetches each university's
  // managers once rather than once per instructor.
  const managerCache = useManagerCache();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);

  const setQueryAndResetPage = useCallback((next: string) => {
    setQuery(next);
    setPage(1);
  }, []);

  const load = useCallback(async () => {
    const params = new URLSearchParams({ page: String(page) });
    if (query.trim()) params.set("search", query.trim());
    return apiGet<InstructorsResponse>(
      `/api/instructors?${params.toString()}`,
      "Could not load instructors.",
    );
  }, [page, query]);

  const { data, error, loading, reload } = useLoad(load, `admin-instructors:${page}:${query}`);

  /* The create dialog has to know which university to put somebody in, and this
   * list is admin-wide. Fetched once and cached — it does not change while
   * somebody is filling in a form. */
  const universitiesLoad = useCallback(
    () =>
      apiGet<{ universities: Array<{ id: string; name: string }> }>(
        "/api/universities?limit=200",
        "Could not load universities.",
      ),
    [],
  );
  const universities = useLoad(universitiesLoad, "universities-for-create");

  /* The categories somebody may assign, from the same table the write is
   * checked against — so the list offered and the list accepted are one list. */
  const [creating, setCreating] = useState(false);
  const rows = data?.instructors ?? [];

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHeader title="Instructors" description="Every instructor across all universities." />
        <TableSkeleton cols={7} />
      </div>
    );
  }
  if (error) {
    return (
      <div className="space-y-6">
        <PageHeader title="Instructors" />
        <ErrorState message="Unable to load instructors" detail={error} onRetry={reload} />
      </div>
    );
  }
  if (!data) return null;

  const isEmpty = data.total === 0 && !query.trim();

  return (
    <div className="space-y-6">
      <PageHeader
        title="Instructors"
        description="Every instructor across all universities."
        actions={<Button onClick={() => setCreating(true)}>Add instructor</Button>}
      />

      <CreateStaffDialog
        open={creating}
        role="INSTRUCTOR"
        universities={universities.data?.universities ?? []}
        onClose={() => setCreating(false)}
        onCreated={() => {
          setCreating(false);
          reload();
        }}
      />

      {/* ── One filter bar, always visible ────────────────────────────────
          The search box used to live inside the table card's header and only
          appeared once there were six instructors, so the screen changed shape
          as the network grew. It is now the same bordered bar every other list
          screen carries, always. */}
      <FilterBar
        isFiltered={Boolean(query.trim())}
        clearLabel="Clear"
        onClear={() => setQueryAndResetPage("")}
      >
        <div className="min-w-[14rem] flex-1">
          <SearchInput
            label="Search instructors"
            value={query}
            onChange={setQueryAndResetPage}
            placeholder="Search by name, email or university…"
          />
        </div>
      </FilterBar>

      {/* One figure, and it is the server's own count over the whole network —
          never the rows on this page, which would answer "twelve of twelve
          hundred" for a search that matched four hundred. */}
      <SummaryStrip>
        <StripStat
          icon={<IconUsers size={20} />}
          chip="primary"
          value={`${rows.length} of ${data.total}`}
          label={data.total === 1 ? "instructor" : "instructors"}
        />
      </SummaryStrip>

      <Card>
        <CardHeader title={`${data.total} instructor${data.total === 1 ? "" : "s"}`} />
        {isEmpty ? (
          <EmptyState
            title="No instructors yet"
            description="Instructors are added by their university's manager."
          />
        ) : rows.length === 0 ? (
          <EmptyState title="No matching instructors" />
        ) : (
          <>
            <div className="hidden md:block">
              <TableWrap>
                <Table caption="Instructors across every university">
                  <THead
                    columns={[
                      { label: "Instructor" },
                      { label: "Email" },
                      { label: "Employee code" },
                      { label: "University" },
                      { label: "Manager" },
                      { label: "Status" },
                      { label: "Action" },
                    ]}
                  />
                  <TBody>
                    {rows.map((i) => (
                      <TR key={i.id}>
                        <TD strong>
                          <Link href={`/admin/instructors/${i.id}`} className="text-primary hover:underline">
                            {i.user.name}
                          </Link>
                        </TD>
                        <TD>{i.user.email}</TD>
                        <TD>{i.employeeCode ?? "—"}</TD>
                        <TD>{i.university.name}</TD>
                        <TD>
                          <ManagerAssign
                            instructorId={i.id}
                            universityId={i.universityId}
                            current={i.manager ? { id: i.manager.id, name: i.manager.name } : null}
                            cache={managerCache}
                            onChanged={reload}
                          />
                        </TD>
                        <TD>
                          <Badge tone={i.user.isActive ? "success" : "neutral"}>
                            {i.user.isActive ? "Active" : "Inactive"}
                          </Badge>
                        </TD>
                        {/* The same destination the name links to, in the
                            column every other list on this network puts it in.
                            One route, so a row cannot offer two "opens". */}
                        <TD>
                          <ButtonLink
                            href={`/admin/instructors/${i.id}`}
                            variant="secondary"
                            size="sm"
                            aria-label={`Open ${i.user.name}`}
                          >
                            View →
                          </ButtonLink>
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </TableWrap>
            </div>
            <div className="md:hidden">
              <CardList>
                {rows.map((i) => (
                  <CardListItem
                    key={i.id}
                    href={`/admin/instructors/${i.id}`}
                    title={i.user.name}
                    subtitle={`${i.university.name} · ${i.manager ? i.manager.name : "Unassigned"}`}
                    trailing={<StatusPill status={i.user.isActive ? "ACTIVE" : "INACTIVE"} />}
                  />
                ))}
              </CardList>
            </div>
          </>
        )}
        <Pagination
          page={data.page}
          limit={data.limit}
          total={data.total}
          hasMore={data.hasMore}
          onPageChange={setPage}
        />
      </Card>
    </div>
  );
}
