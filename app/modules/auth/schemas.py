from typing import Annotated

from pydantic import AfterValidator, BaseModel, EmailStr, Field

# An email as the user typed it, made one form per mailbox (#251): EmailStr
# strips the spaces around it and lower-cases the domain, this lower-cases
# the rest, so Bob@Example.com and bob@example.com are one account.
Email = Annotated[EmailStr, AfterValidator(str.lower)]


# The rules for a new password, at registration and at a change (#237);
# #207 adds strength and reuse checks.
NewPassword = Annotated[str, Field(min_length=8, max_length=128)]


class UserCreate(BaseModel):
    email: Email
    password: NewPassword


class UserLogin(BaseModel):
    email: Email
    password: str


class PasswordChange(BaseModel):
    current_password: str
    new_password: NewPassword


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"
