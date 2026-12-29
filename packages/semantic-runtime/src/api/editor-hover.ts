// Only the editor adapter may project a cursor before proof. Keep this
// capability out of the public runtime facade and normal managed callbacks.
export const presentEditorHover = Symbol('present-editor-hover');
