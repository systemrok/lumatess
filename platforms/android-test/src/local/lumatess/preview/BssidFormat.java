package local.lumatess.preview;

/** A display edit, never a substitute for SmartEncoding.radio at Connect. */
final class BssidFormat {
    final String text;
    final int caret;
    private BssidFormat(String text,int caret){this.text=text;this.caret=caret;}

    // The previous value is already grouped. A collapsed cursor tells backspace
    // from forward delete; deleting only a selected separator removes no digits.
    static BssidFormat edit(String previous,int start,int end,CharSequence insert,int cursor){
        if(insert.length()>64)return null;
        if(insert.length()==0 && end==start+1 && previous.charAt(start)==':'){
            if(cursor==end)start--;
            else if(cursor==start)end++;
        }
        StringBuilder digits=new StringBuilder(12);
        for(int i=0;i<start;i++)if(previous.charAt(i)!=':')digits.append(previous.charAt(i));
        for(int i=0;i<insert.length();i++){
            char c=insert.charAt(i);
            if(c==':' || c=='-' || c==' ')continue;
            if(c>='a' && c<='f')c=(char)(c-'a'+'A');
            if(!(c>='0' && c<='9' || c>='A' && c<='F'))return null;
            digits.append(c);
            if(digits.length()>12)return null;
        }
        int left=digits.length();
        for(int i=end;i<previous.length();i++)if(previous.charAt(i)!=':')digits.append(previous.charAt(i));
        if(digits.length()>12)return null; // Reject the edit, never truncate an address.
        StringBuilder grouped=new StringBuilder(17);
        for(int i=0;i<digits.length();i++){
            if(i>0 && i%2==0)grouped.append(':');
            grouped.append(digits.charAt(i));
        }
        return new BssidFormat(grouped.toString(),left==0?0:left+(left-1)/2);
    }
}
