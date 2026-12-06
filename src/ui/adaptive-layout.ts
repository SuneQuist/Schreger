// Match the existing compact transport on phones and touch-sized laptops.
export const COMPACT_WORKSPACE_QUERY = '(max-width: 1050px), (pointer: coarse) and (max-width: 1400px)';

// A wide but short phone in landscape must not be mistaken for an iPad.
// This also permits an expanded sidebar on sufficiently large split views.
export const TABLET_SIDEBAR_QUERY = '(min-width: 768px) and (min-height: 560px)';
