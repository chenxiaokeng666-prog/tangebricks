import { createFileRoute } from "@tanstack/react-router";

// The selected revision. The history page (its parent route) renders it.
export const Route = createFileRoute("/p/$project/history/$revision")({});
