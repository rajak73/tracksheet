"use client";

/**
 * Manager drill-down: My Team → Instructor → **Instructor Details**.
 *
 * The same component the admin route renders. The server refuses an instructor
 * outside the manager's roster with a 404, so this page needs no tenant check
 * of its own — and cannot acquire a different one by accident.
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

export default function ManagerInstructorReportPage({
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

  const { data, error, loading, reload } = useLoad(load, `manager-instructor-details:${id}`);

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
              { label: "Instructors", href: "/manager/instructors" },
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
