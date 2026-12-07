## Section

See [@fig:a] and [@fig:b] and [@fig:missing] and both [@fig:a; @fig:b]. Also later [@fig:c].

![Alpha *caption* here](images/a.png){#fig:a width=400}

![No label figure](images/n.png)

Inline ![inline img](images/i.png) text.

![Beta caption](images/b.png "title"){#fig:b}

::: note
![Gamma in div](images/c.png){#fig:c}
:::

Text with fig ref at start [@fig:c] and capital [@Fig:a] and suppressed [-@fig:a] and [see @fig:a, p. 3].

![](images/empty.png){#fig:empty}

## Another

Ref to empty [@fig:empty].
