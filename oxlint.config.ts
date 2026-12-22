import solidV2 from "eslint-plugin-solid/configs/v2";

export default {
  jsPlugins: ["eslint-plugin-solid"],
  ignorePatterns: ["**/*.gen.*", "dist", "src-old"],
  settings: solidV2.settings,
  rules: solidV2.rules,
};
