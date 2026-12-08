import { redirect } from "next/navigation";
import { SHOW_OVERVIEW_PAGE } from "@/lib/feature-flags";
import { DEFAULT_LOGIN_REDIRECT } from "@/lib/safe-callback-url";

export default function HomePage() {
  redirect(SHOW_OVERVIEW_PAGE ? "/dashboard" : DEFAULT_LOGIN_REDIRECT);
}
