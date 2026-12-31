/**
 * lib/card-spec.ts: the ONE place the fixed brand card type spec lives in code (playbook R12.9 to R12.11, Appendix A).
 *
 * FINAL (Anand, 2026-12-28): the spec is fixed and identical on every card of a platform (R12.9), shared typography (R12.10).
 * PROVISIONAL (Brand Management Bot's proposal, NOT decided by Anand): the numeric body size and dependent sizes, and every
 * density limit (R12.11). When Anand decides, change the numbers HERE and flip the matching `provisional` flag; nothing else.
 */
export const SHARED = {
  font_family: "Inter", body_weight: 400, title_weight: 800, list_marker_weight: 700, letter_spacing_em: 0, align: "left",
  body_color: "#121818", title_color: "#167076", panel_color: "#F7F5EF", frame_color: "#0C262A", top_align: true, margin_left: 64, margin_right: 64,
} as const;

export interface PlatformSpec {
  canvas: [number, number];
  body_px: number; line_height_px: number; title_px: number; title_line_height_px: number; paragraph_extra_px: number;
  margin_left: number; margin_right: number; text_top_px: number; text_bottom_px: number;
  max_words: number; max_text_line_area_pct: number;
}
const PORTRAIT: PlatformSpec = { canvas: [1080, 1350], body_px: 40, line_height_px: 56, title_px: 48, title_line_height_px: 60, paragraph_extra_px: 28, margin_left: 64, margin_right: 64, text_top_px: 136, text_bottom_px: 1244, max_words: 130, max_text_line_area_pct: 70 };
export const PLATFORM_SPECS: Record<string, PlatformSpec> = {
  linkedin: PORTRAIT, x: PORTRAIT, instagram: PORTRAIT, substack_notes: PORTRAIT,
  substack_post: { ...PORTRAIT, canvas: [1080, 1080], text_bottom_px: 974, max_words: 95, max_text_line_area_pct: 65 },
  x_landscape: { canvas: [1920, 1080], body_px: 64, line_height_px: 90, title_px: 76, title_line_height_px: 95, paragraph_extra_px: 45, margin_left: 115, margin_right: 115, text_top_px: 160, text_bottom_px: 930, max_words: 90, max_text_line_area_pct: 65 },
};
/** PROVISIONAL fields (R12.11). Everything else in SHARED is part of the FINAL fixed system. */
export const PROVISIONAL_FIELDS = ["body_px", "line_height_px", "title_px", "title_line_height_px", "paragraph_extra_px", "max_words", "max_text_line_area_pct"] as const;
