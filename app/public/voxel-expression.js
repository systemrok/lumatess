// Compile a small, total integer language to bounded postfix instructions.
// No JS evaluation, branches, memory access, user functions or variable-length loops.
const operators={'+':[1,4],'-':[1,5],'*':[2,6],'/':[2,7],'%':[2,10]};
export function expression(text,fail){
 if(!text || text.length>256)fail('expression length');
 const tokens=text.match(/[0-9]+|[a-z]+|[()+*/%\-]|[^\s]/g)||[];
 let k=0,depth=0,stack=0;const bytes=[];
 function push(...values){if(++stack>16)fail('expression stack limit');bytes.push(...values);}
 function term(min){
  if(++depth>24)fail('expression nesting limit');const a=tokens[k++];
  if(a==='t'||a==='i')push(a==='t'?2:3);
  else if(a==='(' || a==='rimx'||a==='rimz'){
   if(a!=='(' && tokens[k++]!=='(')fail('function needs parentheses');term(1);if(tokens[k++]!==')')fail('missing closing parenthesis');if(a!=='(')bytes.push(a==='rimx'?8:9);
  }else if(a && /^\d+$/.test(a) && Number(a)<=65535){const n=Number(a);push(1,n&255,n>>>8);}
  else fail('expected t, i, integer or ring coordinate');
  while(Object.hasOwn(operators,tokens[k]) && operators[tokens[k]][0]>=min){const [prec,op]=operators[tokens[k++]];term(prec+1);bytes.push(op);stack--;}
  depth--;
 }
 term(1);if(k!==tokens.length||stack!==1||bytes.length>64)fail('invalid or oversized coordinate expression');return bytes;
}
const rx=[6,6,4,2,1,1,3,5],rz=[3,5,6,6,4,2,1,1];
export function coordinate(code,t,i){const s=[];for(let p=0;p<code.length;p++){
 const op=code[p];if(op===1)s.push(code[++p]|(code[++p]<<8));else if(op===2)s.push(t);else if(op===3)s.push(i);
 else if(op===8||op===9)s.push((op===8?rx:rz)[s.pop()&7]);else{const b=s.pop(),a=s.pop();s.push((op===4?a+b:op===5?a-b:op===6?a*b:op===7?(b?Math.floor(a/b):0):(b?a%b:0))&65535);}
 }return s[0]&7;}
