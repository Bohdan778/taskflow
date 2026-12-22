# Common passwords

Two lists from [SecLists](https://github.com/danielmiessler/SecLists), unchanged, one
password per line:

- `common-passwords.txt` is `Passwords/Common-Credentials/10k-most-common.txt`, the 10,000
  most common passwords;
- `xato-net-10-million-passwords-10000.txt` is
  `Passwords/Common-Credentials/xato-net-10-million-passwords-10000.txt`, the top 10,000 of
  Xato's 10 million leaked passwords, with newer ones such as `password123`.

New passwords on either list are refused, in any case (#207,
`app/modules/auth/passwords.py`). SecLists is under the MIT License:

```
MIT License

Copyright (c) 2018 Daniel Miessler

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
