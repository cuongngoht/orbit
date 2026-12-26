import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { messageText } from "./message-text.js";

const html = (content: string): string => messageText("html", content);

describe("what a Teams message says", () => {
  it("is its words, in the lines they were written in", () => {
    assert.equal(html("<p>Chào anh,</p><p>em gửi <b>báo giá</b>&nbsp;mới.</p>"), "Chào anh,\nem gửi báo giá mới.");
    assert.equal(html("<div>one<br>two</div>\n  <div>three</div>"), "one\ntwo\nthree");
    assert.equal(html("<ul><li>first</li><li>second <i>one</i></li></ul>after"), "- first\n- second one\nafter");
    assert.equal(html("<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>"), "a b\nc");
    assert.equal(messageText("text", "as\n  written &amp; kept"), "as\n  written &amp; kept");
  });

  it("names who is meant, keeps an emoji, and says where a picture is", () => {
    assert.equal(html('<p><at id="0">Ann Nguyen</at> xem giúp em <emoji id="smile" alt="🙂" title="Smile"></emoji></p>'), "@Ann Nguyen xem giúp em 🙂");
    assert.equal(html('<img src="https://graph.microsoft.com/v1.0/chats/x/hostedContents/1/$value" alt="image">see <img itemtype="http://schema.skype.com/Emoji" alt="👍">'), "[picture]see 👍");
    assert.equal(html('<attachment id="1">{"x":1}</attachment>'), "");
  });

  it("keeps the lines and the spaces of code, and nowhere else", () => {
    assert.equal(html("<p>run   this:</p><pre>if (a) {\n  b();\n}</pre>"), "run this:\nif (a) {\n  b();\n}");
    assert.equal(html("<codeblock class=\"Sql\"><code>SELECT 1<br>  FROM x</code></codeblock>"), "SELECT 1\n  FROM x");
  });

  it("holds nothing that hides, reorders or runs", () => {
    assert.equal(html("<script>alert(1)</script><style>p{}</style>a\u202eb\u200bc&#x202e;d"), "abcd");
    assert.equal(html('<a href="https://evil.example">your bank</a>'), "your bank");
    assert.equal(html("&lt;b&gt;not bold&lt;/b&gt;"), "<b>not bold</b>");
  });

  it("is read however deeply its writer nested it", () => {
    assert.equal(html(`${"<div>".repeat(60_000)}deep`), "deep");
  });

  it("is empty when there are no words, or it is not a text at all", () => {
    for (const none of [null, undefined, 7, {}]) assert.equal(messageText("html", none), "");
    assert.equal(html(""), "");
    assert.equal(html("<p>&nbsp;</p>"), "");
  });
});
