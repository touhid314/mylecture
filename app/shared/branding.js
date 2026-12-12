// Length of the MyLecture outro that ends exported videos (and the preview).
export const OUTRO_SECONDS = 3;

// A project keeps the outro until the user deletes it from the timeline.
export const hasOutro = (lecture) => !!lecture && lecture.outro !== false;
