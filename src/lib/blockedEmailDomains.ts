export const blockedEmailDomains = [
  "opollz-test.com", "maildrop.cc", "merrytravelo.com",
  "10mail.org", "10mail.xyz", "anonbox.net", "any.pink", "arcadehearth.com", "boundlesspay.com", "bwmyga.com", "chapsmail.com", "doordashsteals.com", "dropjar.com", "dropmail.me", "emalupe.com", "emlhub.com", "emlpro.com", "euploading.com", "example.com", "example.invalid", "fexbox.org", "fexpost.com", "fextemp.com", "fldubai.com", "freeml.net", "guerrillamailblock.com", "harakirimail.com", "inboxbear.com", "mail2me.co", "mailbox.in.ua", "mailpwr.com", "mailsac.com", "mailto.plus", "mailtowin.com", "marchslurp.com", "maximail.vip", "mechanicspedia.com", "merepost.com", "pickmail.org", "pickmemail.com", "proton.me", "replyloop.com", "robot-mail.com", "rover.info", "spymail.one", "temptami.com", "tupmail.com", "vomoto.com",
] as const;

export function isBlockedEmailDomain(email: string): boolean {
  const domain = email.trim().toLowerCase().split("@")[1];
  return !!domain && blockedEmailDomains.some(blocked => domain === blocked || domain.endsWith(`.${blocked}`));
}