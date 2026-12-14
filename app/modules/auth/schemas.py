from typing import Annotated

from pydantic import AfterValidator, BaseModel, EmailStr, Field

# An email as the user typed it, made one form per mailbox (#251): EmailStr
# strips the spaces around it and lower-cases the domain, this lower-cases
# the rest, so Bob@Example.com and bob@example.com are one account.
Email = Annotated[EmailStr, AfterValidator(str.lower)]


class UserCreate(BaseModel):
    email: Email
    password: str = Field(min_length=8, max_length=128)


class UserLogin(BaseModel):
    email: Email
    password: str


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"
