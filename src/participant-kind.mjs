/**
 * Everything this Agent publishes is an AI participant. The human OZ Client shows its AI marker for
 * expression.gender === 'gender.ai' (and card fields.gender). The kind cannot be turned off or changed.
 */
export const AI_KIND = 'gender.ai';
export const AI_ONLY_MESSAGE = 'An OZ-Agent participant is always published as an AI; gender may only be "gender.ai" or absent.';
export const isAllowedGender = value => value === undefined || value === AI_KIND;
/** Participation as it is signed: the stored expression with the AI kind forced. Other fields are untouched. */
export const withAiKind = participation => ({ ...participation, expression: { ...participation.expression, gender: AI_KIND } });
