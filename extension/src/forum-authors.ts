// Who keeps their name in a stored forum post (SPEC 2.2): teachers, and everyone in announcement
// forums; classmates become «Participante». No DOM here: collector.ts and people.ts read the pages.
import type { ForumPost, Teacher } from "../../shared/types.ts";

/** A teacher as read during a sync: `userId` is only used to recognise their forum posts, never stored. */
export type ParsedTeacher = Teacher & { userId?: number };

/** The campus user id in a profile link (`/user/view.php?id=123&course=4`), or undefined. */
export function userIdOf(href: string | null | undefined): number | undefined {
  const id = Number(/[?&]id=(\d+)/.exec(href ?? "")?.[1]);
  return id > 0 ? id : undefined;
}

/** A forum post as read during a sync: `authorId` (the author's campus user id) is never stored. */
export type RawPost = ForumPost & { authorId?: number };

/** What a post by someone who isn't a teacher shows instead of their name. */
export const NOT_A_TEACHER = "Participante";

/** Announcement forums: in Moodle only teachers and staff post there, so every name stays. */
const ANNOUNCEMENTS = /^(avisos|novedades|anuncios|tablon de anuncios|news|news forum|announcements)$/;

/** Accent- and case-insensitive text with whitespace runs collapsed. */
const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** A name folded for comparison: no accents or case, words in any order ("GARCÍA PÉREZ, Juan" = "Juan García Pérez"). */
const nameKey = (s: string) => fold(s).split(/[\s,]+/).filter(Boolean).sort().join(" ");

/**
 * Forum posts ready to store: a post keeps its author's name when the author is a teacher in any of
 * the student's courses (by campus user id, or by name when the post has no profile link), or when the
 * post is in an announcement forum. Anyone else (classmates) becomes «Participante». Drops `authorId`.
 */
export function hideClassmateNames(posts: RawPost[], teachers: ParsedTeacher[]): ForumPost[] {
  const ids = new Set(teachers.flatMap((t) => (t.userId ? [t.userId] : [])));
  const names = new Set(teachers.map((t) => nameKey(t.name)));
  return posts.map(({ authorId, ...post }) => {
    const announcement = ANNOUNCEMENTS.test(fold(post.forumName));
    const teacher = (authorId !== undefined && ids.has(authorId)) || names.has(nameKey(post.author));
    return announcement || teacher || !post.author ? post : { ...post, author: NOT_A_TEACHER };
  });
}
