import { dataQueryOptions } from "@everr/ui/lib/query-options";
import { withViewerTimeRange } from "@everr/ui/lib/time-range";
import type { CiScope } from "../ci-scope";
import { getCiAttention } from "./server";

export const ciAttentionOptions = (scope: CiScope) =>
  dataQueryOptions({
    queryKey: ["ciAttention", scope],
    queryFn: () => getCiAttention({ data: withViewerTimeRange(scope) }),
  });
