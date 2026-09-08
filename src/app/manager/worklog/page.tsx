"use client";

/** The manager's worklog: their own roster. The screen itself is shared. */

import { WorklogScreen } from "@/app/_components/WorklogScreen";

export default function ManagerWorklogPage() {
  return <WorklogScreen title="Team Worklogs" description="Review activity across your team and follow up where needed." />;
}
