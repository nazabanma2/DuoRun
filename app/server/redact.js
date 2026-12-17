'use strict';
const {stripVTControlCharacters}=require('node:util');
const hidden='[已隐藏]';

// Process the whole value before trimming the UI preview or a command's tail.
// Keep line boundaries so a credential cannot swallow the next CLI verdict.
const field=String.raw`(?:[\w.-]{1,64}[_-])?(?:pass(?:word|wd)|pwd|secret|client[_-]?(?:secret|id)|(?:access|refresh|id|auth|session|private)?[_-]?token|api[_-]?key|access[_-]?key(?:[_-]?id)?|private[_-]?key|session[_-]?id|signature|sig)`;
const value=String.raw`"(?:\\[^\r\n]|[^"\\\r\n])*(?:"|$)|'(?:\\[^\r\n]|[^'\\\r\n])*(?:'|$)|[^\s"',;}&]+`;
const assignment=new RegExp(String.raw`(\b(?:${field}|_authToken)["']?[ \t]*[:=][ \t]*(?:\r?\n[ \t]+)?|--${field}[ \t]+|[?&](?:key|auth|code|session)=|\b(?:Bearer|Basic)[ \t]+|(?:^|\s)(?:-u|--user)[ \t]+(?=["']?[^\s:]+:))(${value})`,'gim');
const escaped=new RegExp(String.raw`(\b${field}\\["'][ \t]*[:=][ \t]*\\["']).*?(?=\\["'](?:[,}\s]|$)|$)`,'gim');
const credential=/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{16,}|github_pat_[\w]{20,}|AIza[\w-]{24,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[\w.-]{20,}|hf_[\w]{20,}|npm_[\w]{20,}|xox[baprs]-[\w-]{12,}|eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,})/g;

function clean(input){
  return stripVTControlCharacters(String(input??'').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g,''))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,hidden)
    .replace(/(\b(?:proxy-authorization|authorization|set-cookie|cookie)["']?[ \t]*[:=][ \t]*)[^\r\n]*/gi,'$1'+hidden)
    .replace(/(https?:\/\/127\.0\.0\.1:\d+\/#)[a-f0-9]{48}\b/gi,'$1'+hidden)
    .replace(/(\b[a-z][\w+.-]{1,24}:\/\/)[^/\s@]+@/gi,'$1'+hidden+'@')
    .replace(escaped,'$1'+hidden)
    .replace(assignment,(_,prefix,v)=>{
      const quote=v[0]==='"'||v[0]==="'"?v[0]:'';
      return prefix+quote+hidden+quote;
    })
    .replace(credential,hidden)
    .replace(/[\w.%+-]{1,80}@[\w.-]+\.[a-z]{2,}\b/gi,hidden);
}

module.exports={clean};
