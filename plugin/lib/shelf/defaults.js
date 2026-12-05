// The default shelf address: the ONE place the plugin names where the free shelf lives. Everything else imports it from here.
// The shelf is a separate public repository; its index.json sits at the repository ROOT and each package is a folder next to it
// (`<root>/<package id>/...`). The release script and the release-mode gate read DEFAULT_SHELF_ADDRESS from this file with a
// regular expression (the line below is kept on one line on purpose): do not wrap it or split the address.
export const SHELF_REPOSITORY = 'willgt-oss/never-twice-shelf';
export const DEFAULT_SHELF_ADDRESS = 'https://raw.githubusercontent.com/willgt-oss/never-twice-shelf/main/index.json';
