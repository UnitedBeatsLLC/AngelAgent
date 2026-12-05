// eslint.config.js - explicit flat config so EVERY source file is lintable,
// including tests/ (the default runner ignored tests/** by matching ignore
// pattern; this opts them back in - the suite must be checked like any code).
export default [
	{
		ignores: ["node_modules/**", "HyperNexus/**", "deepseek-harness/**", "grok-build/**"],
	},
	{
		files: ["**/*.js"],
	},
];
