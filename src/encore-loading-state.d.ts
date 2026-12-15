// Types for encore-loading-state.js (placeholder/skeleton disclosure).
export const SKELETON_CARDS: number;
export const SKELETON_LINE_CLASSES: string[];

export interface PlaceholderDisclosure {
  mode:
    | "skeleton"
    | "placeholder-cards"
    | "placeholder-empty"
    | "refetch-cards"
    | "refetch-empty"
    | "ready";
  isPlaceholder: boolean;
  isRefetch: boolean;
  showFetchCue: boolean;
  cueText: string | null;
  headerText: string;
  suppressCityClaims: boolean;
  suppressEmpty: boolean;
  ariaBusy: boolean;
  dimGrid: boolean;
  countText: string | null;
}

export function placeholderDisclosure(q?: {
  isPending?: boolean;
  isFetching?: boolean;
  isPlaceholderData?: boolean;
  visibleCount?: number;
  city?: string;
}): PlaceholderDisclosure;
