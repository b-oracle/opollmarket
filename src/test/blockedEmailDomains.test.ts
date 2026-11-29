import { expect, it } from "vitest";
import { isBlockedEmailDomain } from "../lib/blockedEmailDomains";

const requested = "10mail.org,10mail.xyz,anonbox.net,any.pink,arcadehearth.com,boundlesspay.com,bwmyga.com,chapsmail.com,doordashsteals.com,dropjar.com,dropmail.me,emalupe.com,emlhub.com,emlpro.com,euploading.com,example.com,example.invalid,fexbox.org,fexpost.com,fextemp.com,fldubai.com,freeml.net,guerrillamailblock.com,harakirimail.com,inboxbear.com,mail2me.co,mailbox.in.ua,mailpwr.com,mailsac.com,mailto.plus,mailtowin.com,marchslurp.com,maximail.vip,mechanicspedia.com,merepost.com,pickmail.org,pickmemail.com,proton.me,replyloop.com,robot-mail.com,rover.info,spymail.one,temptami.com,tupmail.com,vomoto.com".split(",");
for (const domain of requested) it(`blocks ${domain}`, () => {
  expect(isBlockedEmailDomain(`user@${domain}`)).toBe(true);
  expect(isBlockedEmailDomain(`USER@SUB.${domain.toUpperCase()}`)).toBe(true);
  expect(isBlockedEmailDomain(`user@${domain}.safe.test`)).toBe(false);
});
it("allows legitimate unrelated domains", () => {
  expect(isBlockedEmailDomain("user@gmail.com")).toBe(false);
  expect(isBlockedEmailDomain("user@yahoo.com")).toBe(false);
});
for (const domain of ["opollz-test.com", "maildrop.cc", "merrytravelo.com"]) it(`blocks screenshot domain ${domain}`, () => {
  expect(isBlockedEmailDomain(`user@${domain}`)).toBe(true);
  expect(isBlockedEmailDomain(`USER@SUB.${domain.toUpperCase()}`)).toBe(true);
  expect(isBlockedEmailDomain(`user@${domain}.safe.test`)).toBe(false);
});
it("keeps Gmail allowed despite deleting individual blocked Gmail accounts", () => {
  expect(isBlockedEmailDomain("ftlqdygchl@gmail.com")).toBe(false);
  expect(isBlockedEmailDomain("USER@GMAIL.COM")).toBe(false);
});