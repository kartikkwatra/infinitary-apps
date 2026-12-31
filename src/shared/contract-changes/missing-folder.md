# Missing folder

A `turn_failed` event may carry `folderMissing`, the folder the session runs in, when that folder was not there as the turn failed.
A computer that runs work sends it beside a turn's failure, as `failure` on its `turn_ended`, and on `inf:session:open`'s `notOpened` answer when the task's folder there is missing.
The home then keeps the task open with its words unspent, says where the folder belongs and tries again, so the task goes on once the folder is back.
An older home ignores the field and takes the failure as any other, so a turn whose client could not start closes its task as before.
A home hearing an older computer gets no `folderMissing` and takes the failure as any other, as before.
