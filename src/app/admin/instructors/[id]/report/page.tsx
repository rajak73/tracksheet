"use client";

/**
 * Drill-down step 4 (admin): one instructor's recorded work.
 *
 * Universities → University → Instructor Directory → **Instructor Details**.
 * The same component the manager route renders — a manager questioning a figure
 * and an admin checking it must be looking at one screen, not two that agree
 * until somebody edits one of them.
 */

import { use, useCallback } from "react";
import { Breadcrumb, ErrorState, PageHeader, TableSkeleton } from "@/app/_components/ui";
import { InstructorDetails } from "@/app/_components/InstructorDetails";
import { apiGet, useLoad } from "@/app/_lib/api";

type InstructorResponse = {
  instructor: {
    id: string;
    universityId: string;
    employeeCode: string | null;
    user: { name: string; email: string; isActive: boolean };
    manager: { id: string; employeeCode: string | null; user: { name: string } } | null;
    university: { id: string; name: string } | null;
  };
};

export default function AdminInstructorReportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);

  const load = useCallback(
    () =>
      apiGet<InstructorResponse>(`/api/instructors/${id}`, "Could not load this instructor."),
    [id],
  );

  const { data, error, loading, reload } = useLoad(load, `admin-instructor-details:${id}`);

  if (loading) {
    return (
      <div className="space-y-5">
        <PageHeader title="Instructor Details" />
        <TableSkeleton cols={4} />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="space-y-5">
        <PageHeader title="Instructor Details" />
        <ErrorState
          message="Unable to load this instructor"
          detail={error ?? undefined}
          onRetry={reload}
        />
      </div>
    );
  }

  const { instructor } = data;

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={
          <Breadcrumb
            items={[
              { label: "Universities", href: "/admin/universities" },
              {
                label: instructor.university?.name ?? "University",
                href: `/admin/universities/${instructor.universityId}`,
              },
              { label: instructor.user.name },
            ]}
          />
        }
        title="Instructor Details"
        description="What this person recorded, day by day, week by week."
      />
      <InstructorDetails
        instructor={{
          id: instructor.id,
          universityId: instructor.universityId,
          employeeCode: instructor.employeeCode,
          universityName: instructor.university?.name ?? null,
          managerName: instructor.manager?.user.name ?? null,
          user: instructor.user,
        }}
      />
    </div>
  );
}
