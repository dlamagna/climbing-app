// The upstream owner's deployment leaves INSTANCE_ID unset; every added instance (u2, u3, ...) sets it.
export const isOwnerInstance = (env: { INSTANCE_ID?: string }): boolean => !env.INSTANCE_ID;
