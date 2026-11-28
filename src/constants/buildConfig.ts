/**
 * Build-level switches for this fork.
 *
 * This repository is a fork of the upstream DC Lab Sim project and ships
 * without the AWS Amplify backend, so anything that needs an account -- sign
 * in, cloud sync, the feedback form -- is turned off. Progress lives only in
 * the browser's local storage.
 *
 * Flipping AUTH_ENABLED back to true restores the original account UI; the
 * Amplify code itself was left in place.
 */
export const AUTH_ENABLED = false;

/** The original project: the maintained build and its repository. */
export const UPSTREAM_SITE_URL = "https://www.dclabsim.com/";
export const UPSTREAM_REPO_URL = "https://github.com/Seanbo5386/dc-lab-sim";

/** This fork -- where issues and pull requests for THIS build belong. */
export const FORK_REPO_URL = "https://github.com/BlackMetalz/dc-lab-sim";
export const FORK_ISSUES_URL = `${FORK_REPO_URL}/issues`;
